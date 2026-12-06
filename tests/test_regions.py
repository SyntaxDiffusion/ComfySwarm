from claude_swarm.regions import Region, RegionAllocator


def test_allocator_starts_at_origin_for_empty_graph():
    alloc = RegionAllocator(None)
    a, b = alloc.allocate(), alloc.allocate()
    assert (a.x, a.y) == (0.0, 0.0)
    assert b.x == a.x + RegionAllocator.W + RegionAllocator.GUTTER


def test_allocator_places_right_of_existing_graph():
    r = RegionAllocator([-100, 50, 900, 700]).allocate()
    assert (r.x, r.y) == (900 + RegionAllocator.START_GAP, 50)


def test_clamp_keeps_node_inside_region():
    r = Region(100, 100, 1050, 1100)
    assert r.clamp([0, 0]) == [100.0, 100.0]
    assert r.clamp([5000, 5000]) == [100 + 1050 - Region.MARGIN_X, 100 + 1100 - Region.MARGIN_Y]
    assert r.clamp([300, 400]) == [300.0, 400.0]


def test_slots_fill_columns_top_to_bottom():
    r = Region(0, 0, 1050, 1100)
    assert r.slot(0) == [20.0, 20.0]
    assert r.slot(1) == [20.0, 20.0 + Region.ROW]
    per_col = int(r.h // Region.ROW)
    assert r.slot(per_col) == [20.0 + Region.COL, 20.0]


def test_as_list():
    assert Region(1, 2, 3, 4).as_list() == [1, 2, 3, 4]
