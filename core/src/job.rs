//! One download: a grid of flood bits comes in row by row, files go out.
//!
//! The grid is the map's own: Web Mercator at zoom 14, 9.55 m cells at the equator. Outlines follow the
//! cells exactly; only their corners are turned into the coordinates asked for.

use crate::files::{geopackage, shapefile, Feature, Value};
use crate::project;
use crate::trace::{Outline, Shape};
use std::f64::consts::PI;
use std::fmt::Write;

/// Cells around the world at zoom 14.
const WORLD: f64 = (256u32 << 14) as f64;

pub struct Flood {
    pub years: i64,
    bit: u32,
    outline: Option<Outline>,
    pub shapes: Vec<Shape>,
    pub cells: u64,
    /// True area on the ellipsoid (m2), not the swollen area of the web map.
    pub area: f64,
}

impl Flood {
    pub fn points(&self) -> usize { self.shapes.iter().flat_map(|s| &s.rings).map(|r| r.len()).sum() }
}

pub struct Job {
    width: usize,
    /// Cell of the world grid at the top left.
    left: f64,
    top: f64,
    row: f64,
    pub floods: Vec<Flood>,
}

/// Where the corners go: longitude and latitude, or a projected system in its own unit.
pub enum Target {
    Degrees,
    Plane { parameters: [f64; 7], per_metre: f64 },
}

/// Words that go into the files.
pub struct Words<'a> {
    pub layer: &'a str,
    pub about: &'a str,
    pub authority: &'a str,
    pub code: i64,
    pub system: &'a str,
    pub wkt: &'a str,
    pub made: &'a str,
    pub source: &'a str,
    pub limits: &'a str,
}

fn latitude(row: f64) -> f64 { (PI * (1.0 - 2.0 * row / WORLD)).sinh().atan() }

/// Area of one cell (m2) in the world row `row`, on WGS84.
pub fn cell_area(row: f64) -> f64 {
    let f = latitude(row + 0.5);
    let w = 1.0 - 0.006_694_379_990_141_3 * f.sin().powi(2);
    let a = 6_378_137.0;
    let (normal, meridian) = (a / w.sqrt(), a * (1.0 - 0.006_694_379_990_141_3) / w.powf(1.5));
    normal * meridian * (f.cos() * 2.0 * PI / WORLD).powi(2)
}

impl Job {
    /// `floods`: bit in the cell and years of each flood.
    pub fn new(width: usize, left: f64, top: f64, floods: &[(u32, i64)]) -> Self {
        Job { width, left, top, row: top, floods: floods.iter().map(|&(bit, years)| Flood { years, bit, outline: Some(Outline::new(width as i32)), shapes: Vec::new(), cells: 0, area: 0.0 }).collect() }
    }

    /// Whole rows, from the top down.
    pub fn rows(&mut self, cells: &[u8]) {
        for row in cells.chunks_exact(self.width) {
            let size = cell_area(self.row);
            for f in &mut self.floods {
                let bit = f.bit;
                let n = f.outline.as_mut().map_or(0, |o| o.row(|x| row[x] >> bit & 1 == 1));
                f.cells += n as u64;
                f.area += n as f64 * size;
            }
            self.row += 1.0;
        }
    }

    pub fn finish(&mut self) {
        for f in &mut self.floods { if let Some(o) = f.outline.take() { f.shapes = o.finish(); } }
    }

    fn place(&self, c: (i32, i32), to: &Target) -> (f64, f64) {
        let (x, y) = (self.left + c.0 as f64, self.top + c.1 as f64);
        let (lon, lat) = (x / WORLD * 360.0 - 180.0, latitude(y).to_degrees());
        match to {
            Target::Degrees => (lon, lat),
            Target::Plane { parameters, per_metre } => { let (e, n) = project::forward(parameters, lon, lat); (e * per_metre, n * per_metre) }
        }
    }

    fn features(&self, to: &Target, w: &Words) -> Vec<Feature> {
        // floods that touch nothing here have no shape and stay out of the file
        self.floods.iter().filter(|f| f.cells > 0).map(|f| Feature {
            values: vec![Value::Int(f.years), Value::Real(100.0 / f.years as f64), Value::Real(f.area / 4046.872_609_874_252), Value::Real(f.area / 1e6), Value::Int(f.shapes.len() as i64), Value::Text(w.source.into()), Value::Text(w.limits.into())],
            shape: f.shapes.iter().map(|s| s.rings.iter().map(|r| r.iter().map(|&c| self.place(c, to)).collect()).collect()).collect(),
        }).collect()
    }

    pub fn geopackage(&self, to: &Target, w: &Words) -> Vec<u8> {
        geopackage(w.layer, w.about, (w.authority, w.code, w.system, w.wkt), w.made, &FIELDS, &self.features(to, w))
    }

    /// .shp, .shx and .dbf
    pub fn shapefile(&self, to: &Target, w: &Words) -> [Vec<u8>; 3] { shapefile(&FIELDS, &self.features(to, w)) }

    pub fn geojson(&self, w: &Words) -> String {
        let mut o = format!("{{\"type\":\"FeatureCollection\",\"name\":{},\"description\":{},\"features\":[", quoted(w.layer), quoted(w.about));
        for (i, f) in self.floods.iter().filter(|f| f.cells > 0).enumerate() {
            let _ = write!(o, "{}\n{{\"type\":\"Feature\",\"properties\":{{\"years\":{},\"chance_pct\":{},\"area_acres\":{:.2},\"area_km2\":{:.4},\"parts\":{},\"source\":{},\"limits\":{}}},\"geometry\":{{\"type\":\"MultiPolygon\",\"coordinates\":[",
                if i > 0 { "," } else { "" }, f.years, 100.0 / f.years as f64, f.area / 4046.872_609_874_252, f.area / 1e6, f.shapes.len(), quoted(w.source), quoted(w.limits));
            for (k, s) in f.shapes.iter().enumerate() {
                o.push_str(if k > 0 { ",[" } else { "[" });
                for (j, r) in s.rings.iter().enumerate() {
                    o.push_str(if j > 0 { ",[" } else { "[" });
                    for (n, &c) in r.iter().enumerate() { let p = self.place(c, &Target::Degrees); let _ = write!(o, "{}[{:.7},{:.7}]", if n > 0 { "," } else { "" }, p.0, p.1); }
                    o.push(']');
                }
                o.push(']');
            }
            o.push_str("]}}");
        }
        o.push_str("\n]}\n");
        o
    }

    /// For Google Earth. `colors`: one for each flood, as KML writes them (aabbggrr). The largest flood lies lowest.
    pub fn kml(&self, w: &Words, colors: &[&str]) -> String {
        let mut o = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<kml xmlns=\"http://www.opengis.net/kml/2.2\"><Document><name>{}</name><description>{}</description>\n", escaped(w.layer), escaped(w.about));
        for (f, color) in self.floods.iter().zip(colors) {
            let _ = writeln!(o, "<Style id=\"y{}\"><LineStyle><color>ff{}</color><width>1</width></LineStyle><PolyStyle><color>{color}</color></PolyStyle></Style>", f.years, &color[2..]);
        }
        for f in self.floods.iter().rev().filter(|f| f.cells > 0) {
            let _ = write!(o, "<Placemark><name>{}-year flood</name><description>{:.1} acres ({:.2} km2). {}</description><styleUrl>#y{}</styleUrl><MultiGeometry>", f.years, f.area / 4046.872_609_874_252, f.area / 1e6, escaped(w.limits), f.years);
            for s in &f.shapes {
                o.push_str("<Polygon>");
                for (j, r) in s.rings.iter().enumerate() {
                    let side = if j == 0 { "outer" } else { "inner" };
                    let _ = write!(o, "<{side}BoundaryIs><LinearRing><coordinates>");
                    for &c in r { let p = self.place(c, &Target::Degrees); let _ = write!(o, "{:.7},{:.7} ", p.0, p.1); }
                    let _ = write!(o, "</coordinates></LinearRing></{side}BoundaryIs>");
                }
                o.push_str("</Polygon>");
            }
            o.push_str("</MultiGeometry></Placemark>\n");
        }
        o.push_str("</Document></kml>\n");
        o
    }
}

pub const FIELDS: [&str; 7] = ["years", "chance_pct", "area_acres", "area_km2", "parts", "source", "limits"];

fn quoted(t: &str) -> String {
    let mut o = String::from("\"");
    for c in t.chars() {
        match c { '"' => o.push_str("\\\""), '\\' => o.push_str("\\\\"), '\n' => o.push_str("\\n"), c if (c as u32) < 32 => o.push(' '), c => o.push(c) }
    }
    o.push('"');
    o
}

fn escaped(t: &str) -> String { t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;") }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_have_their_true_size() {
        // at 41 N a cell of the web map is 9.5546 m x cos(41) = 7.21 m wide; the ellipsoid changes that by under 1%
        let row = WORLD * (1.0 - (41f64.to_radians().tan().asinh()) / PI) / 2.0;
        let plain = (9.554_628_535_647 * 41f64.to_radians().cos()).powi(2);
        assert!((cell_area(row) / plain - 1.0).abs() < 0.01);
        assert!((latitude(row).to_degrees() - 41.0).abs() < 1e-9);
    }

    #[test]
    fn all_formats_tell_the_same() {
        let mut job = Job::new(4, 800_000.0, 1_570_000.0, &[(0, 2), (5, 100)]);
        job.rows(&[32, 32, 32, 0, 32, 33, 32, 0, 32, 32, 0, 0]);
        job.finish();
        assert_eq!((job.floods[0].cells, job.floods[1].cells), (1, 8));
        let w = Words { layer: "flood", about: "a \"test\" & more", authority: "EPSG", code: 4326, system: "WGS 84", wkt: "", made: "2027-01-01T00:00:00.000Z", source: "s", limits: "l" };
        let j = job.geojson(&w);
        assert_eq!(j.matches("\"Feature\"").count(), 2);
        assert!(j.contains("a \\\"test\\\" & more") && j.contains("\"years\":100"));
        let k = job.kml(&w, &["80ff0000", "8000ff00"]);
        assert!(k.contains("a \"test\" &amp; more") && k.find("100-year").unwrap() < k.find("2-year").unwrap());
        assert_eq!(&job.geopackage(&Target::Degrees, &w)[..15], b"SQLite format 3");
        assert_eq!(job.shapefile(&Target::Degrees, &w)[0][..4], 9994i32.to_be_bytes());
    }
}
