# Строит модель разводки в Fusion 360. Сервер подставляет сцену (js/scene3d.js) вместо метки
# и передаёт скрипт MCP-серверу Fusion. Размеры сцены — мм, внутри Fusion — см.
import base64
import json
import math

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
DIFFERENCE = adsk.fusion.BooleanTypes.DifferenceBooleanType
INTERSECT = adsk.fusion.BooleanTypes.IntersectionBooleanType

# материалы изделий: название и цвет
LOOKS = {
    'ppr': ('PP-R', (240, 240, 236)),
    'ht': ('HT серый RAL 7037', (125, 127, 125)),
    'brass': ('Латунь', (205, 170, 90)),
    'copper': ('Медь', (196, 112, 74)),
    'solder': ('Припой', (205, 205, 200)),
    'bronze': ('Латунь гильз', (222, 190, 120)),
    'steel': ('Сталь', (190, 194, 198)),
    'rubber': ('Резина', (25, 25, 25)),
}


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
    occ.component.opacity = 0.2


def vec(v):
    return adsk.core.Vector3D.create(v['x'], v['y'], v['z'])


def cross_box(c, x, y, l, w, h):
    return tmp.createBox(adsk.core.OrientedBoundingBox3D.create(c, x, y, l, w, h))


def torus(c, axis, big, small):
    # createTorus с осью +Z не учитывает центр — строим в начале координат и переносим
    body = tmp.createTorus(adsk.core.Point3D.create(0, 0, 0), axis, big / 10, small / 10)
    move = adsk.core.Matrix3D.create()
    move.translation = adsk.core.Vector3D.create(c.x, c.y, c.z)
    tmp.transform(body, move)
    return body


def flat(q):
    """Форма нулевой длины: Fusion на такой падает."""
    return 'b' in q and pt(q['a']).distanceTo(pt(q['b'])) < 1e-4


def shape(q):
    """Простая форма из js/fittings3d.js."""
    k = q['k']
    if k == 'cone':
        return tmp.createCylinderOrCone(pt(q['a']), q['ra'] / 10, pt(q['b']), q['rb'] / 10)
    if k == 'ball':
        return tmp.createSphere(pt(q['c']), q['r'] / 10)
    if k == 'ring':
        return torus(pt(q['c']), vec(q['axis']), q['R'], q['r'])
    if k == 'box':
        return cross_box(pt(q['c']), vec(q['x']), vec(q['y']), q['l'] / 10, q['w'] / 10, q['h'] / 10)
    if k == 'hex':  # пересечение трёх брусков, повёрнутых на 60°
        a, b = pt(q['a']), pt(q['b'])
        axis = a.vectorTo(b)
        length, af = axis.length, q['af'] / 10
        axis.normalize()
        side = adsk.core.Vector3D.create(0, 0, 1) if abs(axis.z) < 0.9 else adsk.core.Vector3D.create(1, 0, 0)
        side = axis.crossProduct(side)
        side.normalize()
        mid = adsk.core.Point3D.create((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
        body = None
        for i in range(3):
            turn = adsk.core.Matrix3D.create()
            turn.setToRotation(math.pi / 3 * i, axis, adsk.core.Point3D.create(0, 0, 0))
            x = side.copy()
            x.transformBy(turn)
            slab = cross_box(mid, axis, x, length, af, af * 3)
            if body:
                tmp.booleanOperation(body, slab, INTERSECT)
            else:
                body = slab
        return body
    # bend: часть тора между направлением x и поворотом на ang
    c, x, y, size = pt(q['c']), vec(q['x']), vec(q['y']), (q['R'] + q['r']) / 10 * 4
    axis = x.crossProduct(y)
    axis.normalize()
    body = torus(c, axis, q['R'], q['r'])
    sin, cos = math.sin(q['ang']), math.cos(q['ang'])
    last = adsk.core.Vector3D.create(x.x * sin - y.x * cos, x.y * sin - y.y * cos, x.z * sin - y.z * cos)
    for inside in (y, last):
        inside.normalize()
        half = inside.copy()
        half.scaleBy(size / 2)
        mid = c.copy()
        mid.translateBy(half)
        tmp.booleanOperation(body, cross_box(mid, inside, axis, size, size, size), INTERSECT)
    return body


def build_system(parent, design, scene, s):
    occ = new_group(parent, s['name'])
    color = s['color'].lstrip('#')
    looks = {'system': paint(design, s['name'], [int(color[i:i + 2], 16) for i in (0, 2, 4)])}
    failed = 0
    for q in s['bodies']:
        parts = [shape(a) for a in q['add'] if not flat(a)]
        if not parts:
            continue
        body, rest = parts[0], []
        for other in parts[1:]:
            if not tmp.booleanOperation(body, other, UNION):
                rest.append(other)
        for cut in q.get('cut') or []:
            if not tmp.booleanOperation(body, shape(cut), DIFFERENCE):
                failed += 1
        failed += len(rest)
        kind = q['look']
        if kind not in looks:
            looks[kind] = paint(design, *LOOKS[kind])
        for b in [body] + rest:
            made = occ.component.bRepBodies.add(b)
            made.name = q['name']
            if looks[kind]:
                made.appearance = looks[kind]
    occ.isLightBulbOn = s['visible']
    return failed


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
        failed = sum(build_system(top.component, design, scene, s) for s in scene['systems'])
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
    print(json.dumps({'updated': updated, 'document': doc.name, 'failed': failed}))
