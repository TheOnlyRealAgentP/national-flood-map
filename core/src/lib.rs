//! Calculations for the cross-section tool. No dependencies; the same code runs in the
//! browser (WebAssembly, plain C interface below) and in `cargo test`.
//!
//! The flood data are extents, not depths. A water level at a section can only be
//! ESTIMATED: where the wet area ends on each bank, the ground there is about as high as
//! the modeled water. Both banks are always reported, and the level is withheld when they
//! contradict each other or the ground between them.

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

/// Estimate the water level of one flood on a section: stations and ground in metres,
/// `wet` from the flood extent at the same points.
pub fn level(st: &[f64], z: &[f64], wet: &[bool], lim: &Limits) -> Level {
    let mut r = Level {
        verdict: Verdict::Dry, first: 0, last: 0, left: f64::NAN, right: f64::NAN, level: f64::NAN,
        width: 0.0, total_width: 0.0, stretches: 0, above: f64::NAN,
    };
    let runs = stretches(st, wet, lim.gap);
    // without a stream, the main stretch is the one with the lowest wet ground
    let low = (0..z.len()).filter(|&i| wet[i] && z[i].is_finite()).min_by(|&a, &b| z[a].total_cmp(&z[b]));
    let Some(low) = low else { return r };
    let end = st.len() - 1;
    // a wet sample stands for the ground half way to its neighbours
    let from = |i: usize| if i == 0 { st[0] } else { (st[i - 1] + st[i]) / 2.0 };
    let to = |i: usize| if i == end { st[end] } else { (st[i] + st[i + 1]) / 2.0 };
    r.stretches = runs.len();
    r.total_width = runs.iter().map(|&(a, b)| to(b) - from(a)).sum();
    let away = |r: &(usize, usize)| (st[r.0] - lim.stream).max(lim.stream - st[r.1]).max(0.0);
    let (a, b) = if lim.stream.is_nan() {
        *runs.iter().find(|r| r.0 <= low && low <= r.1).unwrap()
    } else {
        // the mapped stream line can lie beside the real channel by some tens of metres
        match runs.iter().min_by(|x, y| away(x).total_cmp(&away(y))) {
            Some(r) if away(r) <= 60.0 => *r,
            _ => return r,
        }
    };
    (r.first, r.last, r.width) = (a, b, to(b) - from(a));
    let bank = |c: f64| {
        let mut v: Vec<f64> = (0..z.len()).filter(|&i| (st[i] - c).abs() <= lim.edge && z[i].is_finite()).map(|i| z[i]).collect();
        median(&mut v)
    };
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
    r.verdict = if !((r.left - r.right).abs() <= lim.banks) {
        Verdict::BanksDisagree
    } else if r.above > lim.above {
        Verdict::GroundAbove
    } else {
        r.level = mean;
        Verdict::Estimated
    };
    r
}

// ---------------------------------------------------------------- browser interface

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut f64 {
    let mut v = Vec::<f64>::with_capacity(n);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` must come from `alloc(n)` with the same `n`.
#[no_mangle]
pub unsafe extern "C" fn release(p: *mut f64, n: usize) {
    drop(Vec::from_raw_parts(p, 0, n));
}

/// lon/lat pairs in, running distance (m) out.
/// # Safety
/// `lonlat` holds 2n numbers, `out` has room for n.
#[no_mangle]
pub unsafe extern "C" fn stations(lonlat: *const f64, n: usize, out: *mut f64) {
    let p = std::slice::from_raw_parts(lonlat, 2 * n);
    let o = std::slice::from_raw_parts_mut(out, n);
    let mut s = 0.0;
    for i in 0..n {
        if i > 0 { s += distance(p[2 * i - 2], p[2 * i - 1], p[2 * i], p[2 * i + 1]); }
        o[i] = s;
    }
}

/// Level of the flood in `bit` of `mask`. `out` gets 10 numbers in the order of `Level`.
/// # Safety
/// `st`, `z` and `mask` hold n numbers, `lim` 5 (gap, banks, above, edge, stream station or NaN), `out` has room for 10.
#[no_mangle]
pub unsafe extern "C" fn section_level(st: *const f64, z: *const f64, mask: *const f64, n: usize, bit: u32, lim: *const f64, out: *mut f64) {
    let s = |p| std::slice::from_raw_parts(p, n);
    let wet: Vec<bool> = s(mask).iter().map(|&m| (m as u32) >> bit & 1 == 1).collect();
    let l = std::slice::from_raw_parts(lim, 5);
    let r = level(s(st), s(z), &wet, &Limits { gap: l[0], banks: l[1], above: l[2], edge: l[3], stream: l[4] });
    std::slice::from_raw_parts_mut(out, 10).copy_from_slice(&[
        r.verdict as u8 as f64, r.first as f64, r.last as f64, r.left, r.right, r.level, r.width, r.total_width, r.stretches as f64, r.above,
    ]);
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIM: Limits = Limits { gap: 30.0, banks: 0.61, above: 0.1, edge: 3.0, stream: f64::NAN };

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
        let r = level(&st, &z, &wet, &LIM);
        assert_eq!(r.verdict, Verdict::Estimated);
        assert!((r.level - 105.0).abs() < 0.06, "{}", r.level);
        assert!((r.width - 200.0).abs() < 4.1, "{}", r.width);
    }

    #[test]
    fn section_ending_in_water_has_no_level() {
        let (st, z, wet) = valley(105.0);
        let r = level(&st[..255], &z[..255], &wet[..255], &LIM);
        assert_eq!(r.verdict, Verdict::OpenEnded);
        assert!(r.level.is_nan() && r.right.is_nan() && r.left.is_finite());
    }

    #[test]
    fn unequal_banks_have_no_level() {
        let (st, mut z, wet) = valley(105.0);
        for (s, z) in st.iter().zip(z.iter_mut()) { if *s > 560.0 { *z += 2.0; } }
        let r = level(&st, &z, &wet, &LIM);
        assert_eq!(r.verdict, Verdict::BanksDisagree);
        assert!(r.level.is_nan() && (r.right - r.left - 2.0).abs() < 0.2);
    }

    #[test]
    fn wet_hill_between_equal_banks_has_no_level() {
        let (st, mut z, wet) = valley(105.0);
        for (s, z) in st.iter().zip(z.iter_mut()) { if (520.0..=570.0).contains(s) { *z = 108.0; } }
        assert_eq!(level(&st, &z, &wet, &LIM).verdict, Verdict::GroundAbove);
    }

    #[test]
    fn pit_beside_the_river_is_not_the_river() {
        let (st, mut z, mut wet) = valley(105.0);
        for i in 0..st.len() { if (750.0..=850.0).contains(&st[i]) { z[i] = 80.0; wet[i] = true; } }
        let at = |stream| level(&st, &z, &wet, &Limits { stream, ..LIM });
        assert!((at(510.0).level - 105.0).abs() < 0.06);
        assert!(at(f64::NAN).first > 350);
        assert_eq!(at(200.0).verdict, Verdict::Dry);
    }

    #[test]
    fn dry_section_and_split_flood() {
        let (st, z, _) = valley(105.0);
        assert_eq!(level(&st, &z, &vec![false; st.len()], &LIM).verdict, Verdict::Dry);
        let wet: Vec<bool> = st.iter().map(|s| (450.0..=550.0).contains(s) || (700.0..=740.0).contains(s)).collect();
        let r = level(&st, &z, &wet, &LIM);
        assert_eq!((r.stretches, r.verdict), (2, Verdict::Estimated));
        assert!((r.width - 102.0).abs() < 0.1 && (r.total_width - 144.0).abs() < 0.1);
    }
}
