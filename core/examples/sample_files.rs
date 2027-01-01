//! Writes small and large sample files for tests/files_check.py: cargo run --example sample_files DIR
use nfm_core::files::{geopackage, shapefile, Feature, Value};
use nfm_core::trace::trace;

fn main() {
    let dir = std::env::args().nth(1).expect("a folder");
    // a pattern with many holes and islands, large enough to need several pages for one shape
    let wet = |bit: i32| move |x: i32, y: i32| (x * x + 3 * y * y + x * y) % 97 < 30 + 8 * bit;
    let features: Vec<Feature> = [(2, 0), (100, 5)].iter().map(|&(period, bit)| {
        let shapes = trace(400, 300, wet(bit));
        Feature {
            values: vec![Value::Int(period), Value::Real(shapes.iter().map(|s| s.cells).sum::<u64>() as f64), Value::Text(format!("{period}-year flood"))],
            shape: shapes.into_iter().map(|s| s.rings.into_iter().map(|r| r.into_iter().map(|c| (-111.0 + c.0 as f64 * 1e-4, 41.0 - c.1 as f64 * 1e-4)).collect()).collect()).collect(),
        }
    }).collect();
    let fields = ["period_yr", "cells", "label"];
    std::fs::write(format!("{dir}/sample.gpkg"), geopackage("flood_extent", "Sample", ("EPSG", 4326, "", ""), "2026-12-31T00:00:00.000Z", &fields, &features)).unwrap();
    for (end, bytes) in ["shp", "shx", "dbf"].iter().zip(shapefile(&fields, &features)) {
        std::fs::write(format!("{dir}/sample.{end}"), bytes).unwrap();
    }
}
