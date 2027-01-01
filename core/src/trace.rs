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

/// One side between a wet and a dry cell, with the wet cell on its left.
struct Side {
    from: Corner,
    to: Corner,
    group: u32,
}

/// Takes a grid row by row and keeps only its runs of wet cells, so a whole watershed fits in memory.
#[derive(Default)]
pub struct Outline {
    width: i32,
    rows: Vec<Vec<Run>>,
    parent: Vec<u32>,
}

impl Outline {
    pub fn new(width: i32) -> Self {
        Outline { width, ..Default::default() }
    }

    /// The next row, from the top down. Returns how many of its cells are wet.
    pub fn row(&mut self, wet: impl Fn(usize) -> bool) -> u32 {
        let width = self.width as usize;
        let (mut runs, mut x, mut count) = (Vec::new(), 0, 0);
        while x < width {
            if !wet(x) { x += 1; continue }
            let from = x;
            while x < width && wet(x) { x += 1 }
            let group = self.parent.len() as u32;
            self.parent.push(group);
            runs.push(Run { from: from as i32, to: x as i32, group });
            count += (x - from) as u32;
        }
        if let Some(above) = self.rows.last() {
            let (mut i, mut j) = (0, 0);
            while i < above.len() && j < runs.len() {
                if above[i].from < runs[j].to && runs[j].from < above[i].to {
                    let (a, b) = (root(&mut self.parent, above[i].group), root(&mut self.parent, runs[j].group));
                    if a != b { self.parent[a.max(b) as usize] = a.min(b); }
                }
                if above[i].to <= runs[j].to { i += 1 } else { j += 1 }
            }
        }
        runs.shrink_to_fit();
        self.rows.push(runs);
        count
    }

    /// How many runs there are: a measure of the work and memory that `finish` needs.
    pub fn runs(&self) -> usize { self.parent.len() }

    pub fn finish(mut self) -> Vec<Shape> {
        let mut number: HashMap<u32, usize> = HashMap::new();
        let mut shapes: Vec<Shape> = Vec::new();
        for run in self.rows.iter_mut().flatten() {
            let k = root(&mut self.parent, run.group);
            let id = *number.entry(k).or_insert_with(|| { shapes.push(Shape::default()); shapes.len() - 1 });
            run.group = id as u32;
            shapes[id].cells += (run.to - run.from) as u64;
        }
        drop((number, std::mem::take(&mut self.parent)));
        let mut sides = self.sides();
        self.rows = Vec::new();
        sides.sort_unstable_by_key(|s| (s.from.1, s.from.0));
        let mut used = vec![false; sides.len()];
        // At most two sides start at one corner: where two wet cells touch only there.
        let next = |used: &[bool], at: Corner, group: u32| {
            let i = sides.partition_point(|s| (s.from.1, s.from.0) < (at.1, at.0));
            (i..(i + 2).min(sides.len())).find(|&k| sides[k].from == at && sides[k].group == group && !used[k])
        };
        for first in 0..sides.len() {
            if used[first] { continue }
            // walk until back at the start; cut off a loop whenever a corner comes up again
            let (start, group) = (sides[first].from, sides[first].group);
            let mut path: Vec<Corner> = vec![start];
            let mut at: HashMap<Corner, usize> = HashMap::from([(start, 0)]);
            let mut k = first;
            loop {
                used[k] = true;
                let to = sides[k].to;
                if let Some(&i) = at.get(&to) {
                    let mut ring = path.split_off(i);
                    for c in &ring { at.remove(c); }
                    ring.push(to);
                    keep(&mut shapes[group as usize], ring);
                    if path.is_empty() { break }
                }
                at.insert(to, path.len());
                path.push(to);
                match next(&used, to, group) { Some(i) => k = i, None => break }
            }
        }
        for s in &mut shapes {
            // the outer ring runs counter-clockwise and is the only one that does
            if let Some(k) = s.rings.iter().position(|r| turn(r) > 0) { s.rings.swap(0, k) }
        }
        shapes
    }

    fn sides(&self) -> Vec<Side> {
        let mut out = Vec::with_capacity(self.rows.iter().map(|r| r.len() * 4).sum());
        let none: Vec<Run> = Vec::new();
        for (y, here) in self.rows.iter().enumerate() {
            let above = if y > 0 { &self.rows[y - 1] } else { &none };
            let below = self.rows.get(y + 1).unwrap_or(&none);
            let y = y as i32;
            for run in here {
                out.push(Side { from: (run.from, y), to: (run.from, y + 1), group: run.group });
                out.push(Side { from: (run.to, y + 1), to: (run.to, y), group: run.group });
            }
            // tops run to the left, bottoms to the right, only where the neighbor row is dry
            for (other, top) in [(above, true), (below, false)] {
                let mut k = 0;
                for run in here {
                    let mut x = run.from;
                    while k > 0 && other[k - 1].to > run.from { k -= 1 }
                    while x < run.to {
                        while k < other.len() && other[k].to <= x { k += 1 }
                        let stop = if k < other.len() { other[k].from.clamp(x, run.to) } else { run.to };
                        if stop > x {
                            out.push(if top { Side { from: (stop, y), to: (x, y), group: run.group } } else { Side { from: (x, y + 1), to: (stop, y + 1), group: run.group } });
                        }
                        x = if k < other.len() { other[k].to.max(stop) } else { run.to };
                    }
                }
            }
        }
        out
    }
}

/// Polygons of a grid that is asked cell by cell: `wet(column, row)`.
pub fn trace(width: i32, height: i32, wet: impl Fn(i32, i32) -> bool) -> Vec<Shape> {
    let mut o = Outline::new(width);
    for y in 0..height { o.row(|x| wet(x as i32, y)); }
    o.finish()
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
