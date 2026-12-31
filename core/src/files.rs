//! Vector files for the downloads: Shapefile and GeoPackage, written byte by byte so the page needs no
//! server and no library. Formats: ESRI Shapefile Technical Description (1998); OGC GeoPackage 1.3
//! (12-128r17) on the SQLite file format (sqlite.org/fileformat2.html).

/// One attribute value.
#[derive(Clone, Debug)]
pub enum Value {
    Int(i64),
    Real(f64),
    Text(String),
}

/// A polygon: outer ring counter-clockwise, then the holes clockwise; each closed.
pub type Polygon = Vec<Vec<(f64, f64)>>;

pub struct Feature {
    pub shape: Vec<Polygon>,
    pub values: Vec<Value>,
}

fn bounds<'a>(p: impl Iterator<Item = &'a (f64, f64)>) -> [f64; 4] {
    p.fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, q| [b[0].min(q.0), b[1].min(q.1), b[2].max(q.0), b[3].max(q.1)])
}

fn all_points(f: &[Feature]) -> impl Iterator<Item = &(f64, f64)> {
    f.iter().flat_map(|f| f.shape.iter().flatten().flatten())
}

// ---------------------------------------------------------------- Shapefile

/// (.shp, .shx, .dbf). Field names: at most 10 letters.
pub fn shapefile(fields: &[&str], features: &[Feature]) -> [Vec<u8>; 3] {
    let (mut shp, mut shx) = (vec![0u8; 100], vec![0u8; 100]);
    for (n, f) in features.iter().enumerate() {
        let at = shp.len();
        let points: usize = f.shape.iter().flatten().map(|r| r.len()).sum();
        let parts = f.shape.iter().flatten().count();
        let words = (44 + 4 * parts + 16 * points) / 2;
        shp.extend((n as i32 + 1).to_be_bytes());
        shp.extend((words as i32).to_be_bytes());
        shx.extend((at as i32 / 2).to_be_bytes());
        shx.extend((words as i32).to_be_bytes());
        shp.extend(5i32.to_le_bytes());
        for v in bounds(f.shape.iter().flatten().flatten()) { shp.extend(v.to_le_bytes()); }
        shp.extend((parts as i32).to_le_bytes());
        shp.extend((points as i32).to_le_bytes());
        let mut first = 0i32;
        for r in f.shape.iter().flatten() { shp.extend(first.to_le_bytes()); first += r.len() as i32; }
        // Shapefiles want outer rings clockwise and holes the other way
        for r in f.shape.iter().flatten() { for p in r.iter().rev() { shp.extend(p.0.to_le_bytes()); shp.extend(p.1.to_le_bytes()); } }
    }
    let b = if features.is_empty() { [0.0; 4] } else { bounds(all_points(features)) };
    for file in [&mut shp, &mut shx] {
        let words = (file.len() / 2) as i32;
        file[..4].copy_from_slice(&9994i32.to_be_bytes());
        file[24..28].copy_from_slice(&words.to_be_bytes());
        file[28..32].copy_from_slice(&1000i32.to_le_bytes());
        file[32..36].copy_from_slice(&5i32.to_le_bytes());
        for (i, v) in b.iter().enumerate() { file[36 + 8 * i..44 + 8 * i].copy_from_slice(&v.to_le_bytes()); }
    }
    [shp, shx, dbf(fields, features)]
}

fn dbf(fields: &[&str], features: &[Feature]) -> Vec<u8> {
    let text = |v: &Value| match v { Value::Int(i) => i.to_string(), Value::Real(r) => format!("{r:.4}"), Value::Text(t) => t.chars().map(|c| if c.is_ascii() { c } else { '?' }).collect() };
    let widths: Vec<usize> = (0..fields.len()).map(|i| features.iter().map(|f| text(&f.values[i]).len()).max().unwrap_or(1).clamp(1, 254)).collect();
    let mut o = vec![3u8, 126, 12, 31];
    o.extend((features.len() as u32).to_le_bytes());
    o.extend((33 + 32 * fields.len() as u16).to_le_bytes());
    o.extend((1 + widths.iter().sum::<usize>() as u16).to_le_bytes());
    o.resize(32, 0);
    for (i, name) in fields.iter().enumerate() {
        let mut d = [0u8; 32];
        for (k, b) in name.bytes().take(10).enumerate() { d[k] = b; }
        let (kind, places) = match features.first().map(|f| &f.values[i]) { Some(Value::Int(_)) => (b'N', 0), Some(Value::Real(_)) => (b'N', 4), _ => (b'C', 0) };
        (d[11], d[16], d[17]) = (kind, widths[i] as u8, places);
        o.extend(d);
    }
    o.push(13);
    for f in features {
        o.push(b' ');
        for (v, &w) in f.values.iter().zip(&widths) {
            let t = text(v);
            let t = &t[..t.len().min(w)];
            let gap = " ".repeat(w - t.len());
            o.extend(if matches!(v, Value::Text(_)) { format!("{t}{gap}") } else { format!("{gap}{t}") }.bytes());
        }
    }
    o.push(26);
    o
}

// ---------------------------------------------------------------- GeoPackage

const PAGE: usize = 16384;

fn varint(out: &mut Vec<u8>, v: u64) {
    if v > 0x00ff_ffff_ffff_ffff {
        for i in 0..8 { out.push((v >> (57 - 7 * i + 8 - 8)) as u8 & 0x7f | 0x80); }
        out.push(v as u8);
        return;
    }
    let mut b = [0u8; 9];
    let (mut n, mut v) = (0, v);
    loop { b[n] = (v & 0x7f) as u8; n += 1; v >>= 7; if v == 0 { break } }
    for i in (0..n).rev() { out.push(b[i] | if i > 0 { 0x80 } else { 0 }); }
}

enum Cell { Null, Int(i64), Real(f64), Text(String), Blob(Vec<u8>) }

fn record(cells: &[Cell]) -> Vec<u8> {
    let (mut head, mut body) = (Vec::new(), Vec::new());
    for c in cells {
        match c {
            Cell::Null => varint(&mut head, 0),
            Cell::Int(i) => { varint(&mut head, 6); body.extend(i.to_be_bytes()); }
            Cell::Real(r) => { varint(&mut head, 7); body.extend(r.to_be_bytes()); }
            Cell::Text(t) => { varint(&mut head, 13 + 2 * t.len() as u64); body.extend(t.bytes()); }
            Cell::Blob(b) => { varint(&mut head, 12 + 2 * b.len() as u64); body.extend(b); }
        }
    }
    // the header's length counts itself
    let mut out = Vec::new();
    let mut n = head.len() + 1;
    loop { let mut t = Vec::new(); varint(&mut t, n as u64); if t.len() + head.len() == n { out.extend(t); break } n = t.len() + head.len(); }
    out.extend(head);
    out.extend(body);
    out
}

struct Database { pages: Vec<Vec<u8>> }

impl Database {
    fn new() -> Self { Database { pages: vec![vec![0; PAGE]] } } // page 1 is filled last

    fn add(&mut self, page: Vec<u8>) -> u32 { self.pages.push(page); self.pages.len() as u32 }

    /// The part of a record that stays in its page; the rest goes to overflow pages.
    fn cell(&mut self, record: &[u8], most: usize) -> Vec<u8> {
        if record.len() <= most { return record.to_vec() }
        let least = (PAGE - 12) * 32 / 255 - 23;
        let k = least + (record.len() - least) % (PAGE - 4);
        let stay = if k <= most { k } else { least };
        let rest: Vec<&[u8]> = record[stay..].chunks(PAGE - 4).collect();
        let first = self.pages.len() as u32 + 1;
        for (i, part) in rest.iter().enumerate() {
            let mut p = if i + 1 < rest.len() { first + i as u32 + 1 } else { 0 }.to_be_bytes().to_vec();
            p.extend(*part);
            p.resize(PAGE, 0);
            self.add(p);
        }
        let mut out = record[..stay].to_vec();
        out.extend(first.to_be_bytes());
        out
    }

    /// A page of cells. `kind`: 13 table leaf, 10 index leaf, 5 table interior. `at`: where the page header starts.
    fn page(kind: u8, cells: &[Vec<u8>], right: Option<u32>, at: usize) -> Vec<u8> {
        let mut p = vec![0u8; PAGE];
        let head = if right.is_some() { 12 } else { 8 };
        let mut end = PAGE;
        for (i, c) in cells.iter().enumerate() {
            end -= c.len();
            p[end..end + c.len()].copy_from_slice(c);
            p[at + head + 2 * i..at + head + 2 * i + 2].copy_from_slice(&(end as u16).to_be_bytes());
        }
        p[at] = kind;
        p[at + 3..at + 5].copy_from_slice(&(cells.len() as u16).to_be_bytes());
        p[at + 5..at + 7].copy_from_slice(&(end as u16).to_be_bytes());
        if let Some(r) = right { p[at + 8..at + 12].copy_from_slice(&r.to_be_bytes()); }
        p
    }

    fn leaf_cells(&mut self, rows: &[(i64, Vec<Cell>)]) -> Vec<(i64, Vec<u8>)> {
        rows.iter().map(|(id, r)| {
            let r = record(r);
            let mut c = Vec::new();
            varint(&mut c, r.len() as u64);
            varint(&mut c, *id as u64);
            c.extend(self.cell(&r, PAGE - 35));
            (*id, c)
        }).collect()
    }

    /// Store a table and return its root page.
    fn table(&mut self, rows: &[(i64, Vec<Cell>)]) -> u32 {
        let cells = self.leaf_cells(rows);
        let mut level: Vec<(i64, u32)> = Vec::new();
        let (mut now, mut size) = (Vec::new(), 8);
        let mut last = 0;
        for (id, c) in cells {
            if size + c.len() + 2 > PAGE {
                let p = self.add(Self::page(13, &now, None, 0));
                level.push((last, p));
                (now, size) = (Vec::new(), 8);
            }
            size += c.len() + 2;
            now.push(c);
            last = id;
        }
        let p = self.add(Self::page(13, &now, None, 0));
        level.push((last, p));
        while level.len() > 1 {
            level = level.chunks(1000).map(|part| {
                let cells: Vec<Vec<u8>> = part[..part.len() - 1].iter().map(|(id, p)| { let mut c = p.to_be_bytes().to_vec(); varint(&mut c, *id as u64); c }).collect();
                (part[part.len() - 1].0, self.add(Self::page(5, &cells, Some(part[part.len() - 1].1), 0)))
            }).collect();
        }
        level[0].1
    }

    /// Store an index of a few short text keys and return its root page.
    fn index(&mut self, mut keys: Vec<(Vec<String>, i64)>) -> u32 {
        keys.sort();
        let cells: Vec<Vec<u8>> = keys.into_iter().map(|(k, id)| {
            let mut r: Vec<Cell> = k.into_iter().map(Cell::Text).collect();
            r.push(Cell::Int(id));
            let r = record(&r);
            let mut c = Vec::new();
            varint(&mut c, r.len() as u64);
            c.extend(r);
            c
        }).collect();
        self.add(Self::page(10, &cells, None, 0))
    }

    /// Fill page 1: file header and the list of tables. `list`: kind, name, table, root page, SQL.
    fn finish(mut self, list: Vec<(&str, String, String, u32, Option<String>)>) -> Vec<u8> {
        let rows: Vec<(i64, Vec<Cell>)> = list.into_iter().enumerate().map(|(i, (kind, name, table, root, sql))| (i as i64 + 1,
            vec![Cell::Text(kind.into()), Cell::Text(name), Cell::Text(table), Cell::Int(root as i64), sql.map_or(Cell::Null, Cell::Text)])).collect();
        let cells: Vec<Vec<u8>> = self.leaf_cells(&rows).into_iter().map(|c| c.1).collect();
        assert!(108 + cells.iter().map(|c| c.len() + 2).sum::<usize>() < PAGE);
        let mut p = Self::page(13, &cells, None, 100);
        p[..16].copy_from_slice(b"SQLite format 3\0");
        p[16..18].copy_from_slice(&(PAGE as u16).to_be_bytes());
        p[18..24].copy_from_slice(&[1, 1, 0, 64, 32, 32]);
        let mut set = |at: usize, v: u32| p[at..at + 4].copy_from_slice(&v.to_be_bytes());
        set(24, 1);                               // change counter
        set(28, self.pages.len() as u32);
        set(40, 1);                               // schema cookie
        set(44, 4);                               // schema format
        set(56, 1);                               // UTF-8
        set(60, 10300);                           // GeoPackage 1.3
        set(68, 0x4750_4B47);                     // "GPKG"
        set(92, 1);
        set(96, 3_045_000);
        self.pages[0] = p;
        self.pages.concat()
    }
}

/// `srs`: EPSG number, name and WKT. `made`: time as 2026-12-31T00:00:00.000Z. `about` goes to the description.
pub fn geopackage(layer: &str, about: &str, srs: (i64, &str, &str), made: &str, fields: &[&str], features: &[Feature]) -> Vec<u8> {
    let mut db = Database::new();
    let t = |s: &str| Cell::Text(s.into());
    let b = if features.is_empty() { [0.0; 4] } else { bounds(all_points(features)) };
    let mut systems = vec![(-1, vec![t("Undefined Cartesian SRS"), Cell::Null, t("NONE"), Cell::Int(-1), t("undefined"), t("undefined Cartesian coordinate reference system")]),
        (0, vec![t("Undefined geographic SRS"), Cell::Null, t("NONE"), Cell::Int(0), t("undefined"), t("undefined geographic coordinate reference system")])];
    let wgs84 = "GEOGCS[\"WGS 84\",DATUM[\"WGS_1984\",SPHEROID[\"WGS 84\",6378137,298.257223563,AUTHORITY[\"EPSG\",\"7030\"]],AUTHORITY[\"EPSG\",\"6326\"]],PRIMEM[\"Greenwich\",0],UNIT[\"degree\",0.0174532925199433],AUTHORITY[\"EPSG\",\"4326\"]]";
    let mut own = vec![(4326, vec![t("WGS 84 geodetic"), Cell::Null, t("EPSG"), Cell::Int(4326), t(wgs84), Cell::Null])];
    if srs.0 != 4326 { own.push((srs.0, vec![t(srs.1), Cell::Null, t("EPSG"), Cell::Int(srs.0), t(srs.2), Cell::Null])); }
    own.sort_by_key(|s| s.0);
    systems.extend(own);
    let mut list = Vec::new();
    let mut table = |db: &mut Database, name: &str, sql: String, rows: &[(i64, Vec<Cell>)]| { let root = db.table(rows); list.push(("table", name.to_string(), name.to_string(), root, Some(sql))); };
    table(&mut db, "gpkg_spatial_ref_sys", "CREATE TABLE gpkg_spatial_ref_sys (srs_name TEXT NOT NULL,srs_id INTEGER NOT NULL PRIMARY KEY,organization TEXT NOT NULL,organization_coordsys_id INTEGER NOT NULL,definition TEXT NOT NULL,description TEXT)".into(), &systems);
    table(&mut db, "gpkg_contents", "CREATE TABLE gpkg_contents (table_name TEXT NOT NULL PRIMARY KEY,data_type TEXT NOT NULL,identifier TEXT UNIQUE,description TEXT DEFAULT '',last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),min_x DOUBLE,min_y DOUBLE,max_x DOUBLE,max_y DOUBLE,srs_id INTEGER,CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id))".into(),
        &[(1, vec![t(layer), t("features"), t(layer), t(about), t(made), Cell::Real(b[0]), Cell::Real(b[1]), Cell::Real(b[2]), Cell::Real(b[3]), Cell::Int(srs.0)])]);
    table(&mut db, "gpkg_geometry_columns", "CREATE TABLE gpkg_geometry_columns (table_name TEXT NOT NULL,column_name TEXT NOT NULL,geometry_type_name TEXT NOT NULL,srs_id INTEGER NOT NULL,z TINYINT NOT NULL,m TINYINT NOT NULL,CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),CONSTRAINT uk_gc_table_name UNIQUE (table_name),CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id))".into(),
        &[(1, vec![t(layer), t("geom"), t("MULTIPOLYGON"), Cell::Int(srs.0), Cell::Int(0), Cell::Int(0)])]);
    let kinds: String = fields.iter().enumerate().map(|(i, f)| format!(",\"{f}\" {}", match features.first().map(|x| &x.values[i]) { Some(Value::Int(_)) => "INTEGER", Some(Value::Real(_)) => "REAL", _ => "TEXT" })).collect();
    let rows: Vec<(i64, Vec<Cell>)> = features.iter().enumerate().map(|(i, f)| {
        let mut r = vec![Cell::Null, Cell::Blob(blob(&f.shape, srs.0 as i32))];
        r.extend(f.values.iter().map(|v| match v { Value::Int(i) => Cell::Int(*i), Value::Real(x) => Cell::Real(*x), Value::Text(s) => t(s) }));
        (i as i64 + 1, r)
    }).collect();
    table(&mut db, layer, format!("CREATE TABLE \"{layer}\" (fid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,geom MULTIPOLYGON{kinds})"), &rows);
    let sequence = db.table(&[(1, vec![t(layer), Cell::Int(features.len() as i64)])]);
    list.push(("table", "sqlite_sequence".into(), "sqlite_sequence".into(), sequence, Some("CREATE TABLE sqlite_sequence(name,seq)".into())));
    for (name, of, keys) in [("sqlite_autoindex_gpkg_contents_1", "gpkg_contents", vec![layer]), ("sqlite_autoindex_gpkg_contents_2", "gpkg_contents", vec![layer]),
        ("sqlite_autoindex_gpkg_geometry_columns_1", "gpkg_geometry_columns", vec![layer, "geom"]), ("sqlite_autoindex_gpkg_geometry_columns_2", "gpkg_geometry_columns", vec![layer])] {
        let root = db.index(vec![(keys.iter().map(|k| k.to_string()).collect(), 1)]);
        list.push(("index", name.into(), of.into(), root, None));
    }
    // the record of gpkg_spatial_ref_sys has its key in the row number, so the column itself is stored as nothing
    db.finish(list)
}

/// GeoPackage geometry: a small header with the box, then a WKB MultiPolygon.
fn blob(shape: &[Polygon], srs: i32) -> Vec<u8> {
    let mut o = vec![b'G', b'P', 0, 3];
    o.extend(srs.to_le_bytes());
    let b = bounds(shape.iter().flatten().flatten());
    for v in [b[0], b[2], b[1], b[3]] { o.extend(v.to_le_bytes()); }
    let kind = |o: &mut Vec<u8>, k: u32, n: usize| { o.push(1); o.extend(k.to_le_bytes()); o.extend((n as u32).to_le_bytes()); };
    kind(&mut o, 6, shape.len());
    for p in shape {
        kind(&mut o, 3, p.len());
        for r in p {
            o.extend((r.len() as u32).to_le_bytes());
            for q in r { o.extend(q.0.to_le_bytes()); o.extend(q.1.to_le_bytes()); }
        }
    }
    o
}
