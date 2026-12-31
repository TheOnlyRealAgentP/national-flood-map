//! Outlines of the flooded cells, for the vector downloads. The outlines follow the cells exactly.
//!
//! A flood extent is a grid of wet and dry cells. Two wet cells belong together when they share a
//! side. Each group becomes one polygon: one outer ring and a ring for each hole. Rings never
//! cross or touch themselves, so the polygons are valid in every GIS.

use std::collections::HashMap;

/// A corner of the grid: column, row (row 0 at the top).
pub type Corner = (i32, i32);

#[derive(Debug, Default, Clone)]
pub struct Shape {
    /// Outer ring first, then the holes; closed (first corner repeated), only true corners.
    pub rings: Vec<Vec<Corner>>,
    pub cells: u64,
}

struct Run {
    from: i32,
    to: i32, // one past the last cell
    group: u32,
}

fn root(parent: &mut [u32], mut i: u32) -> u32 {
    while parent[i as usize] != i {
        parent[i as usize] = parent[parent[i as usize] as usize];
        i = parent[i as usize];
    }
    i
}

/// Double the area inside a ring; above zero when it runs counter-clockwise seen with rows going up.
fn turn(ring: &[Corner]) -> i64 {
    ring.windows(2).map(|w| w[1].0 as i64 * w[0].1 as i64 - w[0].0 as i64 * w[1].1 as i64).sum()
}

/// Polygons of the wet cells of a grid. `wet(column, row)` is asked once for each cell, row by row.
pub fn trace(width: i32, height: i32, mut wet: impl FnMut(i32, i32) -> bool) -> Vec<Shape> {
    // runs of wet cells in each row, joined into groups across rows
    let mut rows: Vec<Vec<Run>> = Vec::with_capacity(height as usize);
    let mut parent: Vec<u32> = Vec::new();
    for y in 0..height {
        let mut runs = Vec::new();
        let mut x = 0;
        while x < width {
            if !wet(x, y) { x += 1; continue }
            let from = x;
            while { x += 1; x < width && wet(x, y) } {}
            let group = parent.len() as u32;
            parent.push(group);
            runs.push(Run { from, to: x, group });
            x += 1;
        }
        if let Some(above) = rows.last() {
            let (mut i, mut j) = (0, 0);
            while i < above.len() && j < runs.len() {
                if above[i].from < runs[j].to && runs[j].from < above[i].to {
                    let (a, b) = (root(&mut parent, above[i].group), root(&mut parent, runs[j].group));
                    if a != b { parent[a.max(b) as usize] = a.min(b); }
                }
                if above[i].to <= runs[j].to { i += 1 } else { j += 1 }
            }
        }
        rows.push(runs);
    }
    let mut number: HashMap<u32, usize> = HashMap::new();
    let mut shapes: Vec<Shape> = Vec::new();
    for run in rows.iter_mut().flatten() {
        let k = root(&mut parent, run.group);
        let id = *number.entry(k).or_insert_with(|| { shapes.push(Shape::default()); shapes.len() - 1 });
        run.group = id as u32;
        shapes[id].cells += (run.to - run.from) as u64;
    }

    // Sides between wet and dry, each with the wet cell on its left, keyed by where they start.
    // At most two start at one corner: where two wet cells touch only there.
    let mut next: HashMap<Corner, [Option<(Corner, u32)>; 2]> = HashMap::new();
    let mut side = |a: Corner, b: Corner, group: u32| {
        let e = next.entry(a).or_default();
        if e[0].is_none() { e[0] = Some((b, group)) } else { e[1] = Some((b, group)) }
    };
    let none: Vec<Run> = Vec::new();
    for y in 0..height {
        let here = &rows[y as usize];
        for run in here {
            side((run.from, y), (run.from, y + 1), run.group);
            side((run.to, y + 1), (run.to, y), run.group);
        }
        // tops run to the left, bottoms to the right, only where the neighbor row is dry
        for (other, top) in [(if y > 0 { &rows[y as usize - 1] } else { &none }, true), (rows.get(y as usize + 1).unwrap_or(&none), false)] {
            let mut k = 0;
            for run in here {
                let mut x = run.from;
                while k > 0 && other[k - 1].to > run.from { k -= 1 }
                while x < run.to {
                    while k < other.len() && other[k].to <= x { k += 1 }
                    let stop = if k < other.len() { other[k].from.clamp(x, run.to) } else { run.to };
                    if stop > x {
                        if top { side((stop, y), (x, y), run.group) } else { side((x, y + 1), (stop, y + 1), run.group) }
                    }
                    x = if k < other.len() { other[k].to.max(stop) } else { run.to };
                }
            }
        }
    }

    let mut starts: Vec<Corner> = next.keys().copied().collect();
    starts.sort_unstable_by_key(|c| (c.1, c.0));
    for start in starts {
        while let Some((_, group)) = next.get(&start).and_then(|e| e[0].or(e[1])) {
            // walk until back at the start; cut off a loop whenever a corner comes up again
            let mut path: Vec<Corner> = vec![start];
            let mut at: HashMap<Corner, usize> = HashMap::from([(start, 0)]);
            let mut here = start;
            loop {
                let slot = next.get_mut(&here).unwrap();
                let i = (0..2).find(|&i| slot[i].is_some_and(|s| s.1 == group)).unwrap_or(if slot[0].is_some() { 0 } else { 1 });
                let Some((to, _)) = slot[i].take() else { break };
                if let Some(&k) = at.get(&to) {
                    let mut ring = path.split_off(k);
                    for c in &ring { at.remove(c); }
                    ring.push(to);
                    keep(&mut shapes[group as usize], ring);
                    if path.is_empty() { break }
                }
                at.insert(to, path.len());
                path.push(to);
                here = to;
            }
        }
    }
    for s in &mut shapes {
        // the outer ring runs counter-clockwise and is the only one that does
        if let Some(k) = s.rings.iter().position(|r| turn(r) > 0) { s.rings.swap(0, k) }
    }
    shapes
}

/// Store a closed ring without the corners on its straight sides.
fn keep(shape: &mut Shape, ring: Vec<Corner>) {
    let n = ring.len() - 1;
    let straight = |i: usize| {
        let (a, b, c) = (ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]);
        (a.0 == b.0 && b.0 == c.0) || (a.1 == b.1 && b.1 == c.1)
    };
    let mut out: Vec<Corner> = (0..n).filter(|&i| !straight(i)).map(|i| ring[i]).collect();
    out.push(out[0]);
    shape.rings.push(out);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shapes(rows: &[&str]) -> Vec<Shape> {
        let g: Vec<Vec<bool>> = rows.iter().map(|r| r.chars().map(|c| c == '#').collect()).collect();
        trace(g[0].len() as i32, g.len() as i32, |x, y| g[y as usize][x as usize])
    }

    /// Whatever the pattern: areas add up, one outer ring each, no ring meets itself.
    fn sound(all: &[Shape], cells: u64) {
        assert_eq!(all.iter().map(|s| s.cells).sum::<u64>(), cells);
        for s in all {
            assert_eq!(s.rings.iter().map(|r| turn(r)).sum::<i64>(), 2 * s.cells as i64, "{s:?}");
            assert_eq!(s.rings.iter().filter(|r| turn(r) > 0).count(), 1);
            assert!(turn(&s.rings[0]) > 0);
            for r in &s.rings {
                let mut c = r[1..].to_vec();
                c.sort_unstable();
                c.dedup();
                assert_eq!((c.len(), r[0]), (r.len() - 1, r[r.len() - 1]));
            }
        }
    }

    #[test]
    fn block_ring_and_island() {
        let s = shapes(&["#####", "#...#", "#.#.#", "#...#", "#####"]);
        assert_eq!(s.len(), 2);
        assert_eq!((s[0].rings.len(), s[0].rings[0].len(), s[0].cells), (2, 5, 16));
        sound(&s, 17);
    }

    #[test]
    fn cells_that_meet_at_a_corner_stay_apart() {
        let s = shapes(&["#.", ".#"]);
        assert_eq!(s.len(), 2);
        sound(&s, 2);
        // one group that closes around a dry cell across a corner, and two holes that meet at one
        sound(&shapes(&["###", "#.#", "##."]), 7);
        sound(&shapes(&["####", "#.##", "##.#", "####"]), 14);
        sound(&shapes(&[".##", "#.#", "###"]), 7);
    }

    #[test]
    fn any_pattern_is_sound() {
        let mut seed = 11u32;
        for n in 0..300 {
            let (w, h) = (3 + n % 14, 2 + n % 11);
            let g: Vec<bool> = (0..w * h).map(|_| { seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345); seed >> 16 & 7 < 2 + n as u32 % 5 }).collect();
            sound(&trace(w, h, |x, y| g[(y * w + x) as usize]), g.iter().filter(|&&v| v).count() as u64);
        }
    }
}
