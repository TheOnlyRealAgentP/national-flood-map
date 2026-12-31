//! Map projections for the exports: state plane zones (Lambert, transverse Mercator) and UTM,
//! on the GRS80 ellipsoid of NAD83. Forward only, metres out.
//! Formulas: J. P. Snyder, Map Projections: A Working Manual, USGS Professional Paper 1395 (1987),
//! doi 10.3133/pp1395; the transverse Mercator series is Krueger's, to the fourth order.

const A: f64 = 6_378_137.0;
const F: f64 = 1.0 / 298.257_222_101;

/// p = kind (1 Lambert with two parallels, 2 transverse Mercator), latitude and longitude of
/// origin, first parallel or scale, second parallel or 0, false easting, false northing (m).
pub fn forward(p: &[f64; 7], lon: f64, lat: f64) -> (f64, f64) {
    let (x, y) = if p[0] == 1.0 { lambert(p, lon, lat) } else { mercator(p, lon, lat) };
    (x + p[5], y + p[6])
}

fn lambert(p: &[f64; 7], lon: f64, lat: f64) -> (f64, f64) {
    let e = (F * (2.0 - F)).sqrt();
    let m = |f: f64| f.cos() / (1.0 - (e * f.sin()).powi(2)).sqrt();
    // tangent of half the colatitude on the conformal sphere
    let t = |f: f64| (std::f64::consts::FRAC_PI_4 - f / 2.0).tan() / ((1.0 - e * f.sin()) / (1.0 + e * f.sin())).powf(e / 2.0);
    let (f0, f1, f2) = (p[1].to_radians(), p[3].to_radians(), p[4].to_radians());
    let n = (m(f1).ln() - m(f2).ln()) / (t(f1).ln() - t(f2).ln());
    let c = A * m(f1) / (n * t(f1).powf(n));
    let (r, r0) = (c * t(lat.to_radians()).powf(n), c * t(f0).powf(n));
    let theta = n * (lon - p[2]).to_radians();
    (r * theta.sin(), r0 - r * theta.cos())
}

fn mercator(p: &[f64; 7], lon: f64, lat: f64) -> (f64, f64) {
    let n = F / (2.0 - F);
    let (n2, n3, n4) = (n * n, n * n * n, n * n * n * n);
    let radius = A / (1.0 + n) * (1.0 + n2 / 4.0 + n4 / 64.0);
    let a = [
        n / 2.0 - 2.0 * n2 / 3.0 + 5.0 * n3 / 16.0 + 41.0 * n4 / 180.0,
        13.0 * n2 / 48.0 - 3.0 * n3 / 5.0 + 557.0 * n4 / 1440.0,
        61.0 * n3 / 240.0 - 103.0 * n4 / 140.0,
        49561.0 * n4 / 161_280.0,
    ];
    let e = (F * (2.0 - F)).sqrt();
    // tangent of the conformal latitude
    let conformal = |f: f64| (f.tan().asinh() - e * (e * f.sin()).atanh()).sinh();
    let xi = |xi0: f64, eta0: f64| xi0 + (1..=4).map(|j| a[j - 1] * (2.0 * j as f64 * xi0).sin() * (2.0 * j as f64 * eta0).cosh()).sum::<f64>();
    let l = (lon - p[2]).to_radians();
    let t = conformal(lat.to_radians());
    let (xi0, eta0) = (t.atan2(l.cos()), (l.sin() / t.hypot(l.cos())).asinh());
    let eta = eta0 + (1..=4).map(|j| a[j - 1] * (2.0 * j as f64 * xi0).cos() * (2.0 * j as f64 * eta0).sinh()).sum::<f64>();
    let origin = xi(conformal(p[1].to_radians()).atan(), 0.0);
    (p[3] * radius * eta, p[3] * radius * (xi(xi0, eta0) - origin))
}

/// UTM on NAD83, northern half: the seven parameters of the zone.
pub fn utm(zone: f64) -> [f64; 7] {
    [2.0, 0.0, zone * 6.0 - 183.0, 0.9996, 0.0, 500_000.0, 0.0]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reference values from the National Geodetic Survey's NCAT service, NAD83(2011),
    /// for 41.04 N 111.68 W, read on 2026-12-31.
    #[test]
    fn utah_north_and_utm_12_match_the_geodetic_survey() {
        let north = [1.0, 40.0 + 1.0 / 3.0, -111.5, 41.0 + 47.0 / 60.0, 40.0 + 43.0 / 60.0, 500_000.0, 1_000_000.0];
        let (x, y) = forward(&north, -111.68, 41.04);
        assert!((x - 484_865.388).abs() < 0.001 && (y - 1_078_490.377).abs() < 0.001, "{x} {y}");
        let (x, y) = forward(&utm(12.0), -111.68, 41.04);
        assert!((x - 442_845.359).abs() < 0.001 && (y - 4_543_420.152).abs() < 0.001, "{x} {y}");
    }
}
