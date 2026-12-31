//! The interface the page calls (section-data.js): plain numbers in shared memory.

use crate::*;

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

/// Everything about one section. `mask` holds the flood bits of each point, `floods` how many
/// bits count, smallest flood first. `lim`: gap, banks, above, edge, stream, pit, slack, hollow.
/// `stages`: the model's stage for each flood (m), NaN for none.
/// `out`: 11 numbers for each flood in the order of `Level`, then the river's height, the model's bed,
/// the spread and the number of its readings, then for each point 1 where it is wet only for lying low (a pit or hollow).
/// # Safety
/// `st`, `z` and `mask` hold n numbers, `stages` `floods`, `lim` 8, `out` has room for
/// 11 * floods + 4 + n.
#[no_mangle]
pub unsafe extern "C" fn section(st: *const f64, z: *const f64, mask: *const f64, n: usize, floods: usize, stages: *const f64, lim: *const f64, out: *mut f64) {
    let s = |p| std::slice::from_raw_parts(p, n);
    let (st, z, mask) = (s(st), s(z), s(mask));
    let l = std::slice::from_raw_parts(lim, 8);
    let lim = Limits { gap: l[0], banks: l[1], above: l[2], edge: l[3], stream: l[4], pit: l[5], hollow: l[7] };
    let out = std::slice::from_raw_parts_mut(out, 11 * floods + 4 + n);
    let wet: Vec<Vec<bool>> = (0..floods).map(|bit| mask.iter().map(|&m| (m as u32) >> bit & 1 == 1).collect()).collect();
    let any: Vec<bool> = mask.iter().map(|&m| m > 0.0).collect();
    let small = wet.iter().find(|w| w.contains(&true)).unwrap_or(&any);
    let place = place(st, z, &any, small, &lim);
    let mut levels: Vec<Level> = wet.iter().map(|w| level(st, z, w, &place, &lim)).collect();
    let bed = bed(&levels, std::slice::from_raw_parts(stages, floods));
    settle(&mut levels, l[6]);
    for (o, r) in out.chunks_mut(11).zip(&levels) {
        o.copy_from_slice(&[
            r.verdict as u8 as f64, r.first as f64, r.last as f64, r.left, r.right, r.level, r.width, r.total_width, r.stretches as f64, r.above, r.same_as as f64,
        ]);
    }
    out[11 * floods..11 * floods + 4].copy_from_slice(&[place.river.map_or(f64::NAN, |i| z[i]), bed.height, bed.spread, bed.readings as f64]);
    for (o, &m) in out[11 * floods + 4..].iter_mut().zip(&place.low) { *o = m as u8 as f64; }
}

/// Indices of at most `max` points that keep the profile's shape. `out`: how many, the largest
/// height error (m), then the indices.
/// # Safety
/// `st` and `z` hold n numbers, `out` has room for n + 2.
#[no_mangle]
pub unsafe extern "C" fn thinned(st: *const f64, z: *const f64, n: usize, max: usize, out: *mut f64) {
    let (keep, error) = thin(std::slice::from_raw_parts(st, n), std::slice::from_raw_parts(z, n), max);
    let o = std::slice::from_raw_parts_mut(out, n + 2);
    (o[0], o[1]) = (keep.len() as f64, error);
    for (o, k) in o[2..].iter_mut().zip(keep) { *o = k as f64; }
}

/// lon/lat pairs in, easting/northing pairs (m) out; `p` as in `project::forward`.
/// # Safety
/// `p` holds 7 numbers, `lonlat` 2n, `out` has room for 2n.
#[no_mangle]
pub unsafe extern "C" fn projected(p: *const f64, lonlat: *const f64, n: usize, out: *mut f64) {
    let p: &[f64; 7] = &*(p as *const [f64; 7]);
    let (i, o) = (std::slice::from_raw_parts(lonlat, 2 * n), std::slice::from_raw_parts_mut(out, 2 * n));
    for k in 0..n { (o[2 * k], o[2 * k + 1]) = project::forward(p, i[2 * k], i[2 * k + 1]); }
}
