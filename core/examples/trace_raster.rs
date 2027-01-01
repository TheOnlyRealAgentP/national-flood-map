//! Time and size of the outlines of a real watershed: trace_raster FILE WIDTH (one byte a cell, flood bits)
use nfm_core::trace::Outline;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (d, w) = (std::fs::read(&a[1]).unwrap(), a[2].parse::<usize>().unwrap());
    for bit in [0, 5] {
        let t = std::time::Instant::now();
        let mut o = Outline::new(w as i32);
        let cells: u64 = d.chunks(w).map(|r| o.row(|x| r[x] >> bit & 1 == 1) as u64).sum();
        let runs = o.runs();
        let s = o.finish();
        let points: usize = s.iter().flat_map(|s| &s.rings).map(|r| r.len()).sum();
        println!("bit {bit}: {cells} cells, {runs} runs, {} polygons, {points} points, {:.1} MB as coordinates, {:.2} s", s.len(), points as f64 * 16.0 / 1e6, t.elapsed().as_secs_f64());
    }
}
