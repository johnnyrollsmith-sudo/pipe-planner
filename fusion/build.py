# Строит модель разводки в Fusion 360. Сервер подставляет сцену (js/scene3d.js) вместо метки
# и передаёт скрипт MCP-серверу Fusion. Размеры сцены — мм, внутри Fusion — см.
import base64
import json

import adsk.core
import adsk.fusion

SCENE = '__SCENE_BASE64__'
GROUP = 'pipe-planner'
MODEL = 'Разводка'
WALLS = 'Стены'
LABELS = 'Подписи'

app = adsk.core.Application.get()
tmp = adsk.fusion.TemporaryBRepManager.get()
UNION = adsk.fusion.BooleanTypes.UnionBooleanType


def pt(p, z=None):
    return adsk.core.Point3D.create(p['x'] / 10, p['y'] / 10, (p['z'] if z is None else z) / 10)


def cylinder(a, b, d):
    return tmp.createCylinderOrCone(a, d / 20, b, d / 20)


def box(center, along, across, length, width, height):
    return tmp.createBox(adsk.core.OrientedBoundingBox3D.create(
        center, along, across, length / 10, width / 10, height / 10))


def find_document(project_id):
    """Открытый документ, созданный раньше для этого же проекта."""
    for doc in app.documents:
        design = adsk.fusion.Design.cast(doc.products.itemByProductType('DesignProductType'))
        attr = design.attributes.itemByName(GROUP, 'project') if design else None
        if attr and attr.value == project_id:
            return doc
    return None


def paint(design, name, rgb):
    name = f'{GROUP} {name}'
    look = design.appearances.itemByName(name)
    if not look:
        # любой непрозрачный пластик из библиотеки: перекрашиваем его копию
        for lib in app.materialLibraries:
            for src in lib.appearances:
                prop = src.appearanceProperties.itemById('opaque_albedo')
                if prop and 'Plastic' in src.name:
                    look = design.appearances.addByCopy(src, name)
                    break
            if look:
                break
    if look:
        color = adsk.core.ColorProperty.cast(look.appearanceProperties.itemById('opaque_albedo'))
        color.value = adsk.core.Color.create(*rgb, 255)
    return look


def new_group(parent, name):
    occ = parent.occurrences.addNewComponent(adsk.core.Matrix3D.create())
    occ.component.name = name
    return occ


def add_body(comp, body, name):
    comp.bRepBodies.add(body).name = name


def build_walls(parent, design, scene):
    shapes = []
    h = scene['height']
    for w in scene['walls']:
        a, b = pt(w['a'], h / 2), pt(w['b'], h / 2)
        along = a.vectorTo(b)
        length = along.length * 10
        along.normalize()
        across = adsk.core.Vector3D.create(-along.y, along.x, 0)
        mid = adsk.core.Point3D.create((a.x + b.x) / 2, (a.y + b.y) / 2, a.z)
        shapes.append((box(mid, along, across, length, w['t'], h), w['name']))
    for p in scene['posts']:
        shapes.append((cylinder(pt(p, 0), pt(p, h), p['r'] * 2), 'Угол'))
    if not shapes:
        return
    occ = new_group(parent, WALLS)
    body = tmp.copy(shapes[0][0])
    if all(tmp.booleanOperation(body, s, UNION) for s, _ in shapes[1:]):
        shapes = [(body, WALLS)]
    for s, name in shapes:
        add_body(occ.component, s, name)
    look = paint(design, WALLS, (200, 205, 212))
    if look:
        occ.appearance = look
    occ.component.opacity = 0.3


def build_system(parent, design, scene, s):
    occ = new_group(parent, s['name'])
    comp = occ.component
    for p in s['pipes']:
        add_body(comp, cylinder(pt(p['a']), pt(p['b']), p['d']), p['name'])
    for j in s['joints']:
        c = pt(j['p'])
        body = tmp.createSphere(c, max(a['d'] for a in j['arms']) * 0.65 / 10)
        for a in j['arms']:
            v = adsk.core.Vector3D.create(a['dir']['x'], a['dir']['y'], a['dir']['z'])
            v.scaleBy(a['len'] / 10)
            end = c.copy()
            end.translateBy(v)
            tmp.booleanOperation(body, cylinder(c, end, a['d'] * 1.25), UNION)
        add_body(comp, body, j['name'])
    for q in s['sleeves']:
        add_body(comp, cylinder(pt(q['a']), pt(q['b']), q['d']), q['name'])
    for q in s['stacks']:
        add_body(comp, cylinder(pt(q, 0), pt(q, scene['height']), q['d']), q['name'])
    for q in s['boxes']:
        n = adsk.core.Vector3D.create(q['n']['x'], q['n']['y'], 0)
        along = adsk.core.Vector3D.create(-n.y, n.x, 0)
        add_body(comp, box(pt(q['center']), along, n, q['width'], q['depth'], q['height']), q['name'])
    color = s['color'].lstrip('#')
    look = paint(design, s['name'], [int(color[i:i + 2], 16) for i in (0, 2, 4)])
    if look:
        occ.appearance = look
    occ.isLightBulbOn = s['visible']


def build_labels(parent, scene):
    if not scene['labels']:
        return
    comp = new_group(parent, LABELS).component
    sketch = comp.sketches.add(comp.xYConstructionPlane)
    sketch.name = LABELS
    sketch.arePointsShown = False
    sketch.isConstructionGeometryShown = False
    for q in scene['labels']:
        # строка идёт от стены в комнату, чтобы подписи соседних приборов не налезали друг на друга
        size, length = 8, 150
        near = pt(q)
        far = adsk.core.Point3D.create(near.x + q['nx'] * length, near.y + q['ny'] * length, 0)
        forward = q['nx'] > 0.01 or (abs(q['nx']) <= 0.01 and q['ny'] > 0)
        path = sketch.sketchCurves.sketchLines.addByTwoPoints(*((near, far) if forward else (far, near)))
        path.isConstruction = True
        text = sketch.sketchTexts.createInput2(q['text'], size)
        side = adsk.core.HorizontalAlignments
        text.setAsAlongPath(path, True, side.LeftHorizontalAlignment if forward else side.RightHorizontalAlignment, 0)
        sketch.sketchTexts.add(text)


def run(_context: str):
    scene = json.loads(base64.b64decode(SCENE).decode('utf-8'))
    doc = find_document(scene['id'])
    updated = doc is not None
    if updated:
        doc.activate()
    else:
        doc = app.documents.add(adsk.core.DocumentTypes.FusionDesignDocumentType)
    design = adsk.fusion.Design.cast(doc.products.itemByProductType('DesignProductType'))
    if not updated:
        design.designIntent = adsk.fusion.DesignIntentTypes.HybridDesignIntentType
        design.designType = adsk.fusion.DesignTypes.DirectDesignType
        design.attributes.add(GROUP, 'project', scene['id'])
    root = design.rootComponent

    # старую модель убираем только после того, как новая построена целиком
    old = [o for o in root.occurrences if o.component.attributes.itemByName(GROUP, 'model')]
    hidden = {c.component.attributes.itemByName(GROUP, 'group').value
              for o in old for c in o.component.occurrences
              if not c.isLightBulbOn and c.component.attributes.itemByName(GROUP, 'group')}
    top = new_group(root, MODEL)
    try:
        build_walls(top.component, design, scene)
        for s in scene['systems']:
            build_system(top.component, design, scene, s)
        build_labels(top.component, scene)
    except Exception:
        top.deleteMe()
        raise
    for o in old:
        o.deleteMe()
    top.component.name = MODEL
    top.component.attributes.add(GROUP, 'model', '1')
    # системы включаются галочками в планировщике, а скрытые в Fusion стены и подписи остаются скрытыми
    names = [WALLS, LABELS] + [s['name'] for s in scene['systems']]
    for c in top.component.occurrences:
        for name in names:
            if not c.component.name.startswith(name):
                continue
            c.component.name = name  # пока старая модель была на месте, Fusion добавлял «(1)»
            if name in (WALLS, LABELS):
                c.component.attributes.add(GROUP, 'group', name)
                c.isLightBulbOn = name not in hidden

    if not updated:
        view = app.activeViewport
        cam = view.camera
        cam.viewOrientation = adsk.core.ViewOrientations.IsoTopRightViewOrientation
        cam.isFitView = True
        cam.isSmoothTransition = False
        view.camera = cam
    app.activeViewport.refresh()
    print(json.dumps({'updated': updated, 'document': doc.name}))
