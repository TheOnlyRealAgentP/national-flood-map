//! Calculations for the cross-section tool. No dependencies; the same code runs in the
//! browser (WebAssembly, the plain C interface in `browser.rs`) and in `cargo test`.
//!
//! The flood data are extents, not depths. A water level at a section can only be
//! ESTIMATED: where the wet area ends on each bank, the ground there is about as high as
//! the modeled water. Both banks are always reported, and the level is withheld when they
//! contradict each other or the ground between them.

mod browser;
pub mod files;
pub mod job;
pub mod project;
pub mod trace;

/// Distance in metres between two close points on WGS84 (radii of curvature at the mean
/// latitude). Meant for steps of up to a few kilometres.
pub fn distance(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
    const A: f64 = 6_378_137.0;
    const E2: f64 = 0.006_694_379_990_141_3;
    let mid = ((lat1 + lat2) / 2.0).to_radians();
    let w = 1.0 - E2 * mid.sin().powi(2);
    let meridian = A * (1.0 - E2) / w.powf(1.5);
    let normal = A / w.sqrt();
    let dy = (lat2 - lat1).to_radians() * meridian;
    let dx = (lon2 - lon1).to_radians() * normal * mid.cos();
    dx.hypot(dy)
}

/// Why a level is given or withheld.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u8)]
pub enum Verdict {
    Estimated = 0,
    /// The flood does not reach this section.
    Dry = 1,
    /// The section ends inside the flooded area: one bank is missing.
    OpenEnded = 2,
    /// The two banks differ by more than the limit.
    BanksDisagree = 3,
    /// Much of the ground marked wet is higher than the banks' level.
    GroundAbove = 4,
    /// Much of the flooded stretch lies below the river: a pit, whose rim is not the flood's edge.
    BelowRiver = 5,
    /// A smaller flood came out clearly higher than this one, or a larger one lower.
    Contradicts = 6,
    /// A smaller flood came out a little higher, by less than the method can tell apart.
    SameAsSmaller = 7,
}

#[derive(Clone, Copy, Debug)]
pub struct Level {
    pub verdict: Verdict,
    /// Index of the first and last wet sample of the main flooded stretch.
    pub first: usize,
    pub last: usize,
    pub left: f64,
    pub right: f64,
    /// Mean of the two banks; NaN when withheld.
    pub level: f64,
    /// Width of the main stretch, and of everything wet on the section (m).
    pub width: f64,
    pub total_width: f64,
    /// Separate wet stretches on the section.
    pub stretches: usize,
    /// Share of the main stretch's ground above the banks' level (0..1).
    pub above: f64,
    /// For `SameAsSmaller`: which flood it is about the same as (index in the list).
    pub same_as: usize,
}

pub struct Limits {
    /// Dry gaps up to this length inside the flood do not split it (m).
    pub gap: f64,
    /// Largest difference between the banks (m).
    pub banks: f64,
    /// Largest share of wet ground above the level.
    pub above: f64,
    /// The ground at a bank is the median within this distance of the edge (m).
    pub edge: f64,
    /// Station of the stream, NaN if unknown (a line drawn by hand). The flood that counts is the
    /// one at the stream: gravel pits beside a river are lower than its bed, and HAND marks
    /// everything below the bed as wet.
    pub stream: f64,
    /// Wet ground more than this below the river counts as a pit (m).
    pub pit: f64,
    /// Deepest the smallest flood can plausibly stand above the river's surface in the survey (m).
    pub hollow: f64,
}

fn median(v: &mut [f64]) -> f64 {
    if v.is_empty() {
        return f64::NAN;
    }
    v.sort_by(f64::total_cmp);
    let n = v.len();
    if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 }
}

/// Wet stretches as (first, last) sample, bridging dry gaps up to `gap` metres.
pub fn stretches(st: &[f64], wet: &[bool], gap: f64) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    for i in (0..wet.len()).filter(|&i| wet[i]) {
        match out.last_mut() {
            Some(l) if i == l.1 + 1 || st[i] - st[l.1] <= gap => l.1 = i,
            _ => out.push((i, i)),
        }
    }
    out
}

/// Median ground within `edge` metres of a station.
fn ground_at(st: &[f64], z: &[f64], station: f64, edge: f64) -> f64 {
    median(&mut (0..z.len()).filter(|&i| (st[i] - station).abs() <= edge && z[i].is_finite()).map(|i| z[i]).collect::<Vec<_>>())
}

fn lowest(z: &[f64], range: impl Iterator<Item = usize>) -> Option<usize> {
    range.filter(|&i| z[i].is_finite()).min_by(|&a, &b| z[a].total_cmp(&z[b]))
}

/// The river on this section, and ground that is wet on the map only because it is low.
pub struct Place {
    /// Sample with the river's lowest ground. In lidar that is the water surface on the day of
    /// the survey. None without a stream line.
    pub river: Option<usize>,
    /// Wet samples that belong to a pit or hollow.
    pub low: Vec<bool>,
}

/// HAND counts everything below its stream as flooded, at any flow and with or without a
/// connection, so gravel pits and other hollows show as flooded. Two signs give them away:
/// the ground lies more than `lim.pit` below the river, or the smallest flood would have to be
/// deeper than `lim.hollow` to fill the stretch to its banks.
pub fn place(st: &[f64], z: &[f64], any: &[bool], small: &[bool], lim: &Limits) -> Place {
    let n = z.len();
    let runs = stretches(st, small, 10.0);
    let deep = |&(a, b): &(usize, usize)| {
        // the rim is the ground just outside
        let side = |from: f64, to: f64| median(&mut (0..n).filter(|&i| st[i] > from && st[i] < to && z[i].is_finite()).map(|i| z[i]).collect::<Vec<_>>());
        let banks = [(a > 0).then(|| side(st[a] - 2.0 * lim.edge, st[a])), (b + 1 < n).then(|| side(st[b], st[b] + 2.0 * lim.edge))];
        let rim = banks.into_iter().flatten().fold(f64::NAN, f64::min);
        lowest(z, a..=b).is_some_and(|i| rim - z[i] > lim.hollow)
    };
    let (pits, open): (Vec<_>, Vec<_>) = runs.into_iter().partition(deep);
    let mut low = vec![false; n];
    for (a, b) in pits { (a..=b).for_each(|i| low[i] = any[i]); }
    // The river is the lowest wet stretch within 60 m of the stream line that is not a pit. The
    // line can lie further from the real channel; then it is the nearest one within 200 m.
    let away = |r: &(usize, usize)| (st[r.0] - lim.stream).max(lim.stream - st[r.1]).max(0.0);
    let bottom = |r: &(usize, usize)| lowest(z, r.0..=r.1);
    let river = open.iter().filter(|r| away(r) <= 60.0).filter_map(bottom).min_by(|&a, &b| z[a].total_cmp(&z[b]))
        .or_else(|| open.iter().filter(|r| away(r) <= 200.0).min_by(|a, b| away(a).total_cmp(&away(b))).and_then(bottom))
        .or_else(|| lowest(z, (0..n).filter(|&i| (st[i] - lim.stream).abs() <= 60.0 && !low[i])));
    if let Some(r) = river {
        let under: Vec<bool> = (0..n).map(|i| any[i] && z[i] < z[r] - lim.pit).collect();
        for (a, b) in stretches(st, &under, 10.0) {
            if st[b] - st[a] >= 10.0 { (a..=b).for_each(|i| low[i] |= under[i]); } // single samples are left alone
        }
    }
    Place { river, low }
}

/// A larger flood cannot stand lower than a smaller one. `levels` go from the smallest flood to
/// the largest. Where an estimate falls by more than `slack`, both are withdrawn: nothing says
/// which of them is wrong. A smaller fall is within what the method can tell, so the larger flood
/// is reported as about the same. No number is moved.
pub fn settle(levels: &mut [Level], slack: f64) {
    let given = |l: &Level| l.verdict == Verdict::Estimated;
    let n = levels.len();
    loop {
        let worst = (0..n).flat_map(|i| (i + 1..n).map(move |j| (i, j)))
            .filter(|&(i, j)| given(&levels[i]) && given(&levels[j]))
            .map(|(i, j)| (levels[i].level - levels[j].level, i, j))
            .filter(|w| w.0 > slack)
            .max_by(|a, b| a.0.total_cmp(&b.0));
        let Some((_, i, j)) = worst else { break };
        for k in [i, j] {
            levels[k].verdict = Verdict::Contradicts;
            levels[k].level = f64::NAN;
        }
    }
    let mut top: Option<(usize, f64)> = None;
    for k in 0..n {
        if !given(&levels[k]) { continue }
        match top {
            Some((i, h)) if levels[k].level < h => {
                levels[k].verdict = Verdict::SameAsSmaller;
                levels[k].same_as = i;
                levels[k].level = f64::NAN;
            }
            _ => top = Some((k, levels[k].level)),
        }
    }
}

/// The bed the model measures its stages from, read off the map: where a flood ends, the ground is
/// about `stage` above that bed. Every flood gives a reading on each bank.
#[derive(Clone, Copy, Debug)]
pub struct Bed {
    /// Middle of the readings (m); NaN with fewer than four.
    pub height: f64,
    /// Range of the middle half of the readings (m).
    pub spread: f64,
    pub readings: usize,
}

/// NOAA's program leaves water shallower than 0.1 ft out of the extent, so a flood ends where the
/// ground is that much below the water.
const SHALLOW: f64 = 0.03048;

/// `stages` holds the model's stage for each of `levels` (m), NaN where there is none.
pub fn bed(levels: &[Level], stages: &[f64]) -> Bed {
    let mut v: Vec<f64> = levels.iter().zip(stages)
        .filter(|(l, s)| s.is_finite() && !matches!(l.verdict, Verdict::Dry | Verdict::BelowRiver))
        .flat_map(|(l, s)| [l.left, l.right].map(|edge| edge - (s - SHALLOW)))
        .filter(|b| b.is_finite()).collect();
    let n = v.len();
    if n < 4 {
        return Bed { height: f64::NAN, spread: f64::NAN, readings: n };
    }
    v.sort_by(f64::total_cmp);
    let at = |p: f64| { let x = p * (n - 1) as f64; let i = x.floor() as usize; v[i] + (v[(i + 1).min(n - 1)] - v[i]) * (x - i as f64) };
    Bed { height: at(0.5), spread: at(0.75) - at(0.25), readings: n }
}

/// At most `max` of the points of a profile, dropping first those that change its shape least.
/// Returns the kept indices and the largest height error this makes (m). Both ends stay.
pub fn thin(st: &[f64], z: &[f64], max: usize) -> (Vec<usize>, f64) {
    let mut keep: Vec<usize> = (0..st.len()).filter(|&i| z[i].is_finite()).collect();
    let all = keep.clone();
    let line = |a: usize, b: usize, s: f64| z[a] + (z[b] - z[a]) * (s - st[a]) / (st[b] - st[a]);
    while keep.len() > max.max(2) {
        let k = (1..keep.len() - 1).min_by(|&p, &q| {
            let area = |k: usize| (z[keep[k]] - line(keep[k - 1], keep[k + 1], st[keep[k]])).abs() * (st[keep[k + 1]] - st[keep[k - 1]]);
            area(p).total_cmp(&area(q))
        }).unwrap();
        keep.remove(k);
    }
    let mut error = 0.0f64;
    let mut k = 0;
    for &i in &all {
        while k + 2 < keep.len() && st[keep[k + 1]] <= st[i] { k += 1 }
        error = error.max((z[i] - line(keep[k], keep[k + 1], st[i])).abs());
    }
    (keep, error)
}

/// Estimate the water level of one flood on a section: stations and ground in metres,
/// `wet` from the flood extent at the same points, `place` from the function above.
pub fn level(st: &[f64], z: &[f64], wet: &[bool], place: &Place, lim: &Limits) -> Level {
    let mut r = Level {
        verdict: Verdict::Dry, first: 0, last: 0, left: f64::NAN, right: f64::NAN, level: f64::NAN,
        width: 0.0, total_width: 0.0, stretches: 0, above: f64::NAN, same_as: 0,
    };
    let runs = stretches(st, wet, lim.gap);
    let end = st.len() - 1;
    // a wet sample stands for the ground half way to its neighbours
    let from = |i: usize| if i == 0 { st[0] } else { (st[i - 1] + st[i]) / 2.0 };
    let to = |i: usize| if i == end { st[end] } else { (st[i] + st[i + 1]) / 2.0 };
    r.stretches = runs.len();
    r.total_width = runs.iter().map(|&(a, b)| to(b) - from(a)).sum();
    // The stretch that counts is the one at the river. Without a stream line it is the one with the
    // lowest wet ground outside pits. Where a stream line meets no water of this flood, there is none.
    let away = |r: &(usize, usize)| (st[r.0] - lim.stream).max(lim.stream - st[r.1]).max(0.0);
    let holding = |i: usize| runs.iter().find(|r| r.0 <= i && i <= r.1);
    let main = if lim.stream.is_nan() {
        lowest(z, (0..z.len()).filter(|&i| wet[i] && !place.low[i])).or_else(|| lowest(z, (0..z.len()).filter(|&i| wet[i]))).and_then(holding)
    } else {
        place.river.and_then(holding).or_else(|| runs.iter().filter(|r| away(r) <= 60.0).min_by(|a, b| away(a).total_cmp(&away(b))))
    };
    let Some(&(a, b)) = main else { return r }; // widths need no ground, levels do
    (r.first, r.last, r.width) = (a, b, to(b) - from(a));
    let bank = |c: f64| ground_at(st, z, c, lim.edge);
    if a > 0 { r.left = bank(from(a)); }
    if b < end { r.right = bank(to(b)); }
    if a == 0 || b == end {
        r.verdict = Verdict::OpenEnded;
        return r;
    }
    let mean = (r.left + r.right) / 2.0;
    let ground: Vec<f64> = (a..=b).filter(|&i| wet[i] && z[i].is_finite()).map(|i| z[i]).collect();
    // 0.15 m (half a foot) of slack for the ground data and the 10 m cells
    r.above = ground.iter().filter(|&&g| g > mean + 0.15).count() as f64 / ground.len() as f64;
    let pit = (a..=b).filter(|&i| place.low[i]).count() as f64 / (b - a + 1) as f64;
    r.verdict = if pit > 0.2 {
        Verdict::BelowRiver
    } else if !((r.left - r.right).abs() <= lim.banks) {
        Verdict::BanksDisagree
    } else if r.above > lim.above {
        Verdict::GroundAbove
    } else {
        r.level = mean;
        Verdict::Estimated
    };
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIM: Limits = Limits { gap: 30.0, banks: 0.61, above: 0.1, edge: 3.0, stream: f64::NAN, pit: 1.0, hollow: 8.0 };

    /// Everything for one flood, as the page gets it.
    fn one(st: &[f64], z: &[f64], wet: &[bool], lim: &Limits) -> Level {
        level(st, z, wet, &place(st, z, wet, wet, lim), lim)
    }

    /// A valley with straight sides, 1 m every 20 m, lowest at 500 m.
    fn valley(level: f64) -> (Vec<f64>, Vec<f64>, Vec<bool>) {
        let st: Vec<f64> = (0..=500).map(|i| i as f64 * 2.0).collect();
        let z: Vec<f64> = st.iter().map(|s| 100.0 + (s - 500.0).abs() / 20.0).collect();
        let wet = z.iter().map(|&z| z < level).collect();
        (st, z, wet)
    }

    #[test]
    fn distances_match_reference_values() {
        // one degree on WGS84: meridian arc 40..41 N and parallel at 45 N (standard tables)
        assert!((distance(-111.0, 40.0, -111.0, 41.0) - 111_044.26).abs() < 5.0);
        assert!((distance(-111.0, 45.0, -110.0, 45.0) - 78_846.8).abs() < 5.0);
    }

    #[test]
    fn known_valley_gives_known_level_and_width() {
        let (st, z, wet) = valley(105.0);
        let r = one(&st, &z, &wet, &LIM);
        assert_eq!(r.verdict, Verdict::Estimated);
        assert!((r.level - 105.0).abs() < 0.06, "{}", r.level);
        assert!((r.width - 200.0).abs() < 4.1, "{}", r.width);
    }

    #[test]
    fn section_ending_in_water_has_no_level() {
        let (st, z, wet) = valley(105.0);
        let r = one(&st[..255], &z[..255], &wet[..255], &LIM);
        assert_eq!(r.verdict, Verdict::OpenEnded);
        assert!(r.level.is_nan() && r.right.is_nan() && r.left.is_finite());
    }

    #[test]
    fn widths_are_known_without_ground() {
        let (st, z, wet) = valley(105.0);
        let r = one(&st, &vec![f64::NAN; z.len()], &wet, &LIM);
        assert!((r.total_width - 200.0).abs() < 4.1 && r.level.is_nan() && r.verdict != Verdict::Estimated);
    }

    #[test]
    fn unequal_banks_have_no_level() {
        let (st, mut z, wet) = valley(105.0);
        for (s, z) in st.iter().zip(z.iter_mut()) { if *s > 560.0 { *z += 2.0; } }
        let r = one(&st, &z, &wet, &LIM);
        assert_eq!(r.verdict, Verdict::BanksDisagree);
        assert!(r.level.is_nan() && (r.right - r.left - 2.0).abs() < 0.2);
    }

    #[test]
    fn wet_hill_between_equal_banks_has_no_level() {
        let (st, mut z, wet) = valley(105.0);
        for (s, z) in st.iter().zip(z.iter_mut()) { if (520.0..=570.0).contains(s) { *z = 108.0; } }
        assert_eq!(one(&st, &z, &wet, &LIM).verdict, Verdict::GroundAbove);
    }

    #[test]
    fn pit_beside_the_river_is_not_the_river() {
        let (st, mut z, mut wet) = valley(105.0);
        for i in 0..st.len() { if (750.0..=850.0).contains(&st[i]) { z[i] = 80.0; wet[i] = true; } }
        let at = |stream| one(&st, &z, &wet, &Limits { stream, ..LIM });
        assert!((at(510.0).level - 105.0).abs() < 0.06);
        assert!((at(f64::NAN).level - 105.0).abs() < 0.06);
        assert_eq!(at(100.0).verdict, Verdict::Dry);
    }

    #[test]
    fn pits_are_marked_and_give_no_level() {
        let (st, mut z, mut wet) = valley(105.0);
        // a pit that touches the flooded river, 200 m wide and 20 m deep
        for i in 0..st.len() { if (590.0..=790.0).contains(&st[i]) { z[i] = 80.0; wet[i] = true; } }
        let lim = |stream| Limits { stream, banks: 99.0, ..LIM };
        let p = place(&st, &z, &wet, &wet, &lim(500.0));
        assert!(p.low.iter().filter(|&&l| l).count() >= 100);
        assert_eq!(one(&st, &z, &wet, &lim(500.0)).verdict, Verdict::BelowRiver);
        // a shallow hollow, 2 m below the river and apart from it: only the first sign sees it
        let (st, mut z, mut wet) = valley(105.0);
        for i in 0..st.len() { if (750.0..=850.0).contains(&st[i]) { z[i] = 98.0; wet[i] = true; } }
        let marked = |stream| { let p = place(&st, &z, &wet, &wet, &lim(stream)); (0..st.len()).filter(|&i| p.low[i]).map(|i| st[i]).collect::<Vec<_>>() };
        assert_eq!((marked(500.0)[0], *marked(500.0).last().unwrap()), (750.0, 850.0));
    }

    /// As near Uintah, Utah: the stream line runs beside a pit, 170 m from the real channel.
    #[test]
    fn stream_line_beside_a_pit_still_finds_the_river() {
        let (st, mut z, mut wet) = valley(105.0);
        for i in 0..st.len() { if (100.0..=310.0).contains(&st[i]) { z[i] = 70.0; wet[i] = true; } }
        let r = one(&st, &z, &wet, &Limits { stream: 320.0, ..LIM });
        assert_eq!(r.verdict, Verdict::Estimated);
        assert!((r.level - 105.0).abs() < 0.06 && r.first > 190);
    }

    fn given(h: f64) -> Level {
        let (st, z, wet) = valley(105.0);
        Level { level: h, ..one(&st, &z, &wet, &LIM) }
    }

    #[test]
    fn levels_never_fall_silently() {
        // 0.03 m lower: about the same as the flood before it
        let mut l = [given(10.0), given(11.0), given(10.97), given(11.5)];
        settle(&mut l, 0.15);
        assert_eq!(l.map(|l| l.verdict), [Verdict::Estimated, Verdict::Estimated, Verdict::SameAsSmaller, Verdict::Estimated]);
        assert_eq!((l[2].same_as, l[1].level, l[3].level), (1, 11.0, 11.5));
        assert!(l[2].level.is_nan());
        // 1 m lower: both withdrawn, the rest stays
        let mut l = [given(10.0), given(12.0), given(11.0), given(12.5)];
        settle(&mut l, 0.15);
        assert_eq!(l.map(|l| l.verdict), [Verdict::Estimated, Verdict::Contradicts, Verdict::Contradicts, Verdict::Estimated]);
        // whatever comes in, the numbers that go out rise
        let mut seed = 7u32;
        for _ in 0..500 {
            let mut l: Vec<Level> = (0..7).map(|_| { seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345); given((seed >> 16) as f64 % 400.0 / 100.0) }).collect();
            settle(&mut l, 0.15);
            let v: Vec<f64> = l.iter().filter(|l| l.verdict == Verdict::Estimated).map(|l| l.level).collect();
            assert!(v.windows(2).all(|w| w[1] >= w[0]), "{v:?}");
        }
    }

    #[test]
    fn bed_comes_back_from_the_edges() {
        // bed at 100 m, stages 1 to 6 m; one bank of one flood is off by 5 m and does not matter
        let stages = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0];
        let mut l: Vec<Level> = stages.iter().map(|s| { let (st, z, wet) = valley(100.0 + s - SHALLOW); one(&st, &z, &wet, &LIM) }).collect();
        l[2].left += 5.0;
        let b = bed(&l, &stages);
        assert_eq!(b.readings, 12);
        assert!((b.height - 100.0).abs() < 0.06 && b.spread < 0.1, "{b:?}");
        // without a stage, or with too few floods, there is no bed
        assert!(bed(&l, &[f64::NAN; 6]).height.is_nan());
        assert!(bed(&l[..1], &stages[..1]).height.is_nan());
    }

    #[test]
    fn thinning_keeps_ends_and_shape() {
        let st: Vec<f64> = (0..3000).map(|i| i as f64).collect();
        let z: Vec<f64> = st.iter().map(|s| 50.0 + 5.0 * (s / 90.0).sin() + (s / 7.0).sin() * 0.05).collect();
        let (k, e) = thin(&st, &z, 500);
        assert_eq!((k.len(), k[0], k[499]), (500, 0, 2999));
        assert!(e > 0.0 && e < 0.1, "{e}");
        // a straight slope with one step needs only its corners
        let z: Vec<f64> = st.iter().map(|&s| if s < 1500.0 { 10.0 } else { 20.0 }).collect();
        let (k, e) = thin(&st, &z, 4);
        assert_eq!((k, e), (vec![0, 1499, 1500, 2999], 0.0));
    }

    #[test]
    fn dry_section_and_split_flood() {
        let (st, z, _) = valley(105.0);
        assert_eq!(one(&st, &z, &vec![false; st.len()], &LIM).verdict, Verdict::Dry);
        let wet: Vec<bool> = st.iter().map(|s| (450.0..=550.0).contains(s) || (700.0..=740.0).contains(s)).collect();
        let r = one(&st, &z, &wet, &LIM);
        assert_eq!((r.stretches, r.verdict), (2, Verdict::Estimated));
        assert!((r.width - 102.0).abs() < 0.1 && (r.total_width - 144.0).abs() < 0.1);
    }
}
