import bpy, math, random, sys
from mathutils import Vector

random.seed(7)
OUT = sys.argv[sys.argv.index('--') + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene


def lin(h):
    def c(v):
        v = v / 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return (c(int(h[1:3], 16)), c(int(h[3:5], 16)), c(int(h[5:7], 16)), 1)


GREEN = lin('#1DB954')
PALETTE = ['#FF4E6B']
WHITE = lin('#FFFFFF')
DARK = lin('#191414')


def principled(name, color, rough=0.3, coat=0.0, emit=None, strength=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = color
    b.inputs['Roughness'].default_value = rough
    if coat:
        b.inputs['Coat Weight'].default_value = coat
    if emit:
        b.inputs['Emission Color'].default_value = emit
        b.inputs['Emission Strength'].default_value = strength
    return m


def hair_mat(name, color):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    h = nt.nodes.new('ShaderNodeBsdfHairPrincipled')
    h.parametrization = 'COLOR'
    h.inputs['Color'].default_value = color
    h.inputs['Roughness'].default_value = 0.42
    h.inputs['Radial Roughness'].default_value = 0.75
    nt.links.new(h.outputs[0], out.inputs['Surface'])
    return m


M_SKIN = principled('skin', GREEN, 0.9)
M_FUR = hair_mat('fur', GREEN)
M_WHITE = principled('plastic_white', WHITE, 0.22, coat=0.6)
M_CUSHION = principled('cushion', lin('#2A2424'), 0.6)
M_BLACK = principled('gloss_black', lin('#0A0808'), 0.08, coat=1.0)
M_EYEWHITE = principled('eye_white', WHITE, 0.12, coat=1.0)


def smooth(o):
    for p in o.data.polygons:
        p.use_smooth = True


def activate(o):
    for x in bpy.context.selected_objects:
        x.select_set(False)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)


def apply_tf(o):
    activate(o)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)


def soften(o, bevel=0.0, levels=2):
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL')
        b.width = bevel
        b.segments = 6
    s = o.modifiers.new('sub', 'SUBSURF')
    s.levels = levels
    s.render_levels = levels


def add_fur(o, length=0.085, count=5000, children=45):
    o.data.materials.append(M_SKIN)
    o.data.materials.append(M_FUR)
    mod = o.modifiers.new('fur', 'PARTICLE_SYSTEM')
    ps = mod.particle_system.settings
    ps.type = 'HAIR'
    ps.count = count
    ps.hair_length = length
    ps.use_advanced_hair = False
    ps.use_even_distribution = True
    ps.child_type = 'INTERPOLATED'
    ps.child_percent = 6
    ps.rendered_child_count = children
    ps.roughness_1 = 0.035
    ps.roughness_endpoint = 0.03
    ps.roughness_end_shape = 1.0
    ps.roughness_2 = 0.02
    ps.root_radius = 1.0
    ps.tip_radius = 0.15
    ps.radius_scale = 0.0016
    ps.use_close_tip = True
    ps.render_step = 4
    ps.display_step = 2
    ps.material_slot = 'fur'


# ---------- bodies ----------
XS = [0.0]
FLOOR = 0.03


def body_cube(cx):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(cx, 0, FLOOR + 0.44))
    o = bpy.context.object
    o.scale = (1.0, 0.8, 0.88)
    apply_tf(o)
    soften(o, bevel=0.24, levels=2)
    smooth(o)
    return o


def body_cloud(cx):
    mb = bpy.data.metaballs.new('cloud')
    mb.resolution = 0.03
    mb.render_resolution = 0.03
    o = bpy.data.objects.new('cloud', mb)
    sc.collection.objects.link(o)
    for x, z, r in [(-0.42, 0.30, 0.42), (0.0, 0.52, 0.52), (0.42, 0.34, 0.44), (0.0, 0.22, 0.46),
                    (-0.2, 0.5, 0.36), (0.25, 0.55, 0.36)]:
        e = mb.elements.new()
        e.co = (x, 0, z)
        e.radius = r
    bpy.context.view_layer.update()
    activate(o)
    bpy.ops.object.convert(target='MESH')
    o = bpy.context.object
    bpy.context.view_layer.update()
    d = o.dimensions
    o.scale = (1.15 / d.x, 0.78 / d.y, 0.88 / d.z)
    apply_tf(o)
    bpy.context.view_layer.update()
    zs = [v.co.z for v in o.data.vertices]
    xs = [v.co.x for v in o.data.vertices]
    off = Vector(((max(xs) + min(xs)) / 2, 0, min(zs)))
    for v in o.data.vertices:
        v.co -= off
    o.location = (cx, 0, FLOOR)
    smooth(o)
    return o


def body_cat(cx):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, segments=48, ring_count=32, location=(cx, 0, FLOOR + 0.45))
    head = bpy.context.object
    head.scale = (1.06, 0.86, 0.9)
    apply_tf(head)
    ears = []
    for s in (-1, 1):
        bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=0.18, radius2=0.02, depth=0.34,
                                        location=(cx + s * 0.29, 0, FLOOR + 0.84), rotation=(0, s * 0.42, 0))
        e = bpy.context.object
        e.scale = (1, 0.6, 1)
        apply_tf(e)
        ears.append(e)
    for x in bpy.context.selected_objects:
        x.select_set(False)
    for e in ears:
        e.select_set(True)
    head.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.object.join()
    soften(head, levels=1)
    smooth(head)
    return head


def body_drop(cx):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, segments=48, ring_count=40, location=(0, 0, 0))
    o = bpy.context.object
    for v in o.data.vertices:
        if v.co.z > 0:
            t = v.co.z / 0.5
            k = 1 - 0.55 * t ** 1.4
            v.co.x *= k
            v.co.y *= k
            v.co.z += 0.33 * t ** 2.2
    o.scale = (0.9, 0.78, 0.86)
    apply_tf(o)
    zs = [v.co.z for v in o.data.vertices]
    for v in o.data.vertices:
        v.co.z -= min(zs)
    o.location = (cx, 0, FLOOR)
    soften(o, levels=1)
    smooth(o)
    return o


bodies = [body_cube(x) for x in XS]
bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()


def ray(o, origin, direction):
    hit, loc, *_ = sc.ray_cast(dg, Vector(origin), Vector(direction))
    return loc if hit else None


def front_y(x, z):
    l = ray(None, (x, -5, z), (0, 1, 0))
    return l.y if l else -0.4


def side_x(cx, z, s):
    l = ray(None, (cx + s * 0.74, 0, z), (-s, 0, 0))
    return abs(l.x - cx) if l else 0.5


def top_z(cx, x_off=0.0):
    l = ray(None, (cx + x_off, 0, 5), (0, 0, -1))
    return l.z if l else 1.0


FUR = 0.07
specs = [dict(finish='vinyl', eyes='bead', ex=0.17, ez=0.56, er=0.075, mz=0.40, mw=0.075, cup=0.54) for _ in XS]
meas = []
for cx, sp in zip(XS, specs):
    m = dict(
        eyes=[(cx + s * sp['ex'], front_y(cx + s * sp['ex'], sp['ez'])) for s in (-1, 1)],
        hw=max(side_x(cx, sp['cup'], -1), side_x(cx, sp['cup'], 1)),
        top=top_z(cx),
        mouth=[(cx + u * sp['mw'], front_y(cx + u * sp['mw'], sp['mz'])) for u in (-1, -0.5, 0, 0.5, 1)],
        nose=front_y(cx, sp['mz'] + 0.05),
    )
    meas.append(m)

M_VINYL = principled('vinyl', GREEN, 0.5, coat=0.25)
M_GLOSS = principled('gloss', GREEN, 0.12, coat=1.0)
M_JELLY = principled('jelly', GREEN, 0.18, coat=0.5)
jb = M_JELLY.node_tree.nodes['Principled BSDF']
jb.inputs['Transmission Weight'].default_value = 0.35
jb.inputs['Subsurface Weight'].default_value = 0.6
jb.inputs['Subsurface Radius'].default_value = (0.2, 0.6, 0.25)
jb.inputs['IOR'].default_value = 1.35
for o, sp in zip(bodies, specs):
    f = sp['finish']
    if f == 'fur':
        add_fur(o)
    else:
        o.data.materials.append(principled('vinyl%d' % bodies.index(o), lin(PALETTE[bodies.index(o)]), 0.5, coat=0.25))


# ---------- accessories ----------
def sphere(loc, r, mat, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, segments=32, ring_count=16, location=loc)
    o = bpy.context.object
    o.scale = scale
    smooth(o)
    o.data.materials.append(mat)
    return o


def curve(points, bevel, mat):
    cu = bpy.data.curves.new('c', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = bevel
    cu.bevel_resolution = 6
    cu.use_fill_caps = True
    s = cu.splines.new('NURBS')
    s.points.add(len(points) - 1)
    for p, c in zip(s.points, points):
        p.co = (c[0], c[1], c[2], 1)
    s.use_endpoint_u = True
    s.order_u = 3
    o = bpy.data.objects.new('c', cu)
    sc.collection.objects.link(o)
    cu.materials.append(mat)
    return o


def headphones(cx, cz, hw, top, FUR):
    a = hw + FUR + 0.05
    b = top + FUR + 0.15 - cz
    pts = [(cx + a * math.cos(math.pi * i / 30), 0.02, cz + b * math.sin(math.pi * i / 30)) for i in range(31)]
    curve(pts, 0.04, M_WHITE)
    for s in (-1, 1):
        bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.17, depth=0.14,
                                            location=(cx + s * (a + 0.02), 0.02, cz), rotation=(0, math.pi / 2, 0))
        c = bpy.context.object
        b2 = c.modifiers.new('b', 'BEVEL')
        b2.width = 0.05
        b2.segments = 6
        smooth(c)
        c.data.materials.append(M_WHITE)
        bpy.ops.mesh.primitive_torus_add(major_radius=0.14, minor_radius=0.045,
                                         location=(cx + s * (a - 0.07), 0.02, cz), rotation=(0, math.pi / 2, 0))
        t = bpy.context.object
        smooth(t)
        t.data.materials.append(M_CUSHION)


POSE = sys.argv[sys.argv.index('--') + 3]
M_PINK = principled('pink_gloss', lin(PALETTE[0]), 0.25, coat=0.8)


def surf(x, z, out=0.005):
    return front_y(x, z) + out


def note(x, z, s, mat):
    sphere((x, -0.05, z), 0.085 * s, mat, (1.35, 0.8, 1))
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=0.018 * s, depth=0.34 * s,
                                        location=(x + 0.098 * s, -0.05, z + 0.17 * s))
    st = bpy.context.object
    smooth(st)
    st.data.materials.append(mat)
    tx, tz = x + 0.098 * s, z + 0.33 * s
    curve([(tx, -0.05, tz), (tx + 0.09 * s, -0.05, tz - 0.05 * s), (tx + 0.1 * s, -0.05, tz - 0.14 * s),
           (tx + 0.06 * s, -0.05, tz - 0.2 * s)], 0.02 * s, mat)


for cx, sp, m in zip(XS, specs, meas):
    FUR = 0.0
    ez, mz = sp['ez'], sp['mz']
    for (x, y) in m['eyes']:
        if POSE == 'playing':
            pts = [(x + 0.075 * u, surf(x + 0.075 * u, ez - 0.01 + 0.04 * (1 - u * u)) - 0.01,
                    ez - 0.01 + 0.04 * (1 - u * u)) for u in (-1, -0.5, 0, 0.5, 1)]
            curve(pts, 0.017, M_BLACK)
        else:
            sphere((x, y + 0.01, ez), sp['er'], M_BLACK, (1, 0.75, 1))
        if POSE == 'offline':
            inner = 1 if x < cx else -1
            bx0, bx1 = x - inner * 0.07, x + inner * 0.06
            pts = [(bx, surf(bx, bz) - 0.01, bz) for bx, bz in
                   ((bx0, ez + 0.115), ((bx0 + bx1) / 2, ez + 0.135), (bx1, ez + 0.165))]
            curve(pts, 0.014, M_BLACK)
    if POSE == 'playing':
        w, dpt = 0.11, 0.07
        pts = [(cx + w * u, surf(cx + w * u, mz - dpt * (1 - u * u)) - 0.005, mz + 0.01 - dpt * (1 - u * u))
               for u in (-1, -0.6, -0.3, 0, 0.3, 0.6, 1)]
        curve(pts, 0.02, M_BLACK)
    elif POSE == 'offline':
        w = 0.06
        pts = [(cx + w * u, surf(cx + w * u, mz) - 0.005, mz - 0.025 + 0.025 * (1 - u * u)) for u in (-1, -0.5, 0, 0.5, 1)]
        curve(pts, 0.015, M_BLACK)
    else:
        pts = [(x, y + 0.005, mz - 0.035 * (1 - ((x - cx) / sp['mw']) ** 2)) for x, y in m['mouth']]
        curve(pts, 0.015, M_BLACK)
    headphones(cx, sp['cup'], m['hw'], m['top'], FUR)

BASE = set(sc.collection.objects)
if POSE == 'playing':
    note(-0.86, 0.95, 1.0, M_PINK)
    note(-0.6, 1.3, 0.75, M_WHITE)
if POSE == 'offline':
    c = Vector((0.66, -0.05, 1.08))
    for r in (0.09, 0.18, 0.27):
        curve([(c.x + r * math.cos(a), c.y, c.z + r * math.sin(a)) for a in
               [math.radians(45 + 15 * i) for i in range(7)]], 0.028, M_WHITE)
    sphere((c.x, c.y, c.z + 0.005), 0.038, M_WHITE)
    curve([(c.x - 0.22, c.y - 0.05, c.z + 0.32), (c.x, c.y - 0.05, c.z + 0.135), (c.x + 0.22, c.y - 0.05, c.z - 0.05)],
          0.032, M_PINK)

# ---------- stage ----------
CHARS = bpy.data.collections.new('chars')
sc.collection.children.link(CHARS)
for ob in list(sc.collection.objects):
    CHARS.objects.link(ob)
if POSE == 'playing':
    piv = bpy.data.objects.new('pivot', None)
    sc.collection.objects.link(piv)
    piv.location = (0, 0, 0.03)
    bpy.context.view_layer.update()
    for ob in list(CHARS.objects):
        if ob in BASE:
            ob.parent = piv
            ob.matrix_parent_inverse = piv.matrix_world.inverted()
    piv.rotation_euler = (0, 0.17, 0)

bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, 0))
fl = bpy.context.object
fm = principled('floor', lin('#191414'), 0.35)
fm.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = 0.25
fl.data.materials.append(fm)
bpy.data.objects.remove(fl)

dots = [principled('dot_g', WHITE, 1, emit=WHITE, strength=5), principled('dot_w', WHITE, 1, emit=WHITE, strength=6),
        principled('dot_m', lin('#CFCFE0'), 1, emit=lin('#CFCFE0'), strength=5)]
for i in range(0):
    sphere((random.uniform(-10, 10), random.uniform(7, 14), random.uniform(0.6, 6)), random.uniform(0.05, 0.11),
           random.choice(dots))

w = bpy.data.worlds.new('w')
sc.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = lin('#191414')


def light(name, loc, energy, size, color=(1, 1, 1), target=(0, 0, 0.5)):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    ld.size = size
    ld.color = color
    o = bpy.data.objects.new(name, ld)
    sc.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    o.light_linking.receiver_collection = CHARS


light('key', (-3.5, -5, 5), 700, 5)
light('fill', (4.5, -4.5, 2), 160, 4)
light('rim', (1, 5, 4.5), 900, 4, (0.9, 1, 0.93))
light('rim_g', (-5, 3.5, 1.5), 600, 3)

cd = bpy.data.cameras.new('cam')
cd.lens = 50
cd.dof.use_dof = False
cd.dof.focus_distance = 7.6
cd.dof.aperture_fstop = 1.6
cam = bpy.data.objects.new('cam', cd)
sc.collection.objects.link(cam)
cam.location = (0, -3.4, 0.8)
cam.rotation_euler = (Vector((0, 0, 0.66)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
sc.camera = cam

# ---------- render ----------
sc.render.engine = 'CYCLES'
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'CUDA'
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == 'CUDA'
    sc.cycles.device = 'GPU'
except Exception as e:
    print('GPU setup failed', e)
sc.cycles.samples = int(sys.argv[sys.argv.index('--') + 2])
sc.cycles.use_denoising = True
sc.render.resolution_x = 1024
sc.render.resolution_y = 1024
sc.render.film_transparent = False
sc.view_settings.view_transform = 'Standard'
for look in ('AgX - Punchy', 'Punchy'):
    try:
        sc.view_settings.look = look
        break
    except Exception:
        pass
sc.render.filepath = OUT + '.png'
bpy.ops.wm.save_as_mainfile(filepath=OUT + '.blend')
bpy.ops.render.render(write_still=True)
print('DONE', OUT)
