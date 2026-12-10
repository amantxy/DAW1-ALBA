/* Motor "tipo MySQL" para el IDE: interpreta el DDL de MySQL y guarda los datos en SQLite (sql.js).
   No es un servidor MySQL: cubre lo que se ve en el Tema 5 (DDL, restricciones, usuarios) y DML sencillo. */
(function (raiz) {
"use strict";

function ErrorSQL(num, msg) { var e = new Error("ERROR " + num + ": " + msg); e.mysql = true; return e; }
function min(s) { return String(s).toLowerCase(); }
function clon(o) { return JSON.parse(JSON.stringify(o)); }
function q(n) { return '"' + String(n).replace(/"/g, '""') + '"'; }
function bq(n) { return "`" + String(n).replace(/`/g, "``") + "`"; }
function lit(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (v instanceof Uint8Array) return "X'" + Array.prototype.map.call(v, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("") + "'";
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/* ---------- Analizador léxico ---------- */
function lex(sql) {
  var t = [], i = 0, n = sql.length, c, j, v;
  function add(tipo, val, a, b) { t.push({ t: tipo, v: val, a: a, b: b }); }
  while (i < n) {
    c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "#" || (c === "-" && sql[i + 1] === "-" && (i + 2 >= n || /\s/.test(sql[i + 2])))) { while (i < n && sql[i] !== "\n") i++; continue; }
    if (c === "/" && sql[i + 1] === "*") { j = sql.indexOf("*/", i + 2); if (j < 0) throw ErrorSQL(1064, "Comentario /* sin cerrar."); i = j + 2; continue; }
    if (c === "/" && sql[i + 1] === "/") throw ErrorSQL(1064, "// no es un comentario en MySQL. Usa -- (con un espacio detrás), # o /* */.");
    if (c === "'" || c === '"' || c === "`") {
      v = ""; j = i + 1;
      for (;;) {
        if (j >= n) throw ErrorSQL(1064, "Falta cerrar " + c + ".");
        if (sql[j] === "\\" && c !== "`") { var e = sql[j + 1]; v += e === "n" ? "\n" : e === "t" ? "\t" : e; j += 2; continue; }
        if (sql[j] === c) { if (sql[j + 1] === c) { v += c; j += 2; continue; } break; }
        v += sql[j++];
      }
      add(c === "`" ? "bq" : "str", v, i, j + 1); i = j + 1; continue;
    }
    var m = /^(\d+(\.\d+)?([eE][+-]?\d+)?)(?![A-Za-z_])/.exec(sql.slice(i));
    if (m) { add("num", m[0], i, i + m[0].length); i += m[0].length; continue; }
    m = /^[A-Za-z0-9_$À-ɏ]+/.exec(sql.slice(i));
    if (m) { add("id", m[0], i, i + m[0].length); i += m[0].length; continue; }
    m = /^(<=>|<=|>=|<>|!=|\|\||&&|:=|[(),.;=<>+\-*\/%@!])/.exec(sql.slice(i));
    if (m) { add("sym", m[0], i, i + m[0].length); i += m[0].length; continue; }
    throw ErrorSQL(1064, "Carácter no válido: " + c);
  }
  return t;
}

/* Parte un script en sentencias respetando cadenas y comentarios. */
function sentencias(sql) {
  var out = [], i = 0, ini = 0, n = sql.length, c;
  function corta(fin) {
    var s = sql.slice(ini, fin), toks;
    try { toks = lex(s); } catch (e) { out.push({ sql: s.trim(), a: ini, b: fin, error: e }); return; }
    if (toks.length) out.push({ sql: s.slice(toks[0].a).trim(), a: ini + toks[0].a, b: fin, toks: null });
  }
  while (i < n) {
    c = sql[i];
    if (c === "#" || (c === "-" && sql[i + 1] === "-" && (i + 2 >= n || /\s/.test(sql[i + 2])))) { while (i < n && sql[i] !== "\n") i++; continue; }
    if (c === "/" && sql[i + 1] === "*") { var f = sql.indexOf("*/", i + 2); i = f < 0 ? n : f + 2; continue; }
    if (c === "'" || c === '"' || c === "`") { i++; while (i < n) { if (sql[i] === "\\" && c !== "`") { i += 2; continue; } if (sql[i] === c) break; i++; } i++; continue; }
    if (c === ";") { corta(i); ini = ++i; continue; }
    i++;
  }
  if (ini < n) corta(n);
  return out;
}

/* ---------- Cursor sobre los tokens ---------- */
function Cursor(toks, sql) { this.k = toks; this.i = 0; this.sql = sql; }
Cursor.prototype = {
  ver: function (d) { return this.k[this.i + (d || 0)]; },
  fin: function () { return this.i >= this.k.length; },
  es: function () { for (var j = 0; j < arguments.length; j++) { var t = this.k[this.i + j]; if (!t || (t.t !== "id" && t.t !== "sym") || t.v.toUpperCase() !== arguments[j]) return false; } return true; },
  si: function () { if (this.es.apply(this, arguments)) { this.i += arguments.length; return true; } return false; },
  pide: function () { for (var j = 0; j < arguments.length; j++) if (!this.si(arguments[j])) this.mal("se esperaba " + arguments[j]); },
  mal: function (q2) { var t = this.ver(); throw ErrorSQL(1064, "Error de sintaxis" + (t ? " cerca de «" + this.sql.slice(t.a, t.a + 40).replace(/\s+/g, " ") + "»" : " al final de la sentencia (¿falta algo o un paréntesis?)") + (q2 ? ": " + q2 : "") + "."); },
  nombre: function () { var t = this.ver(); if (!t || (t.t !== "id" && t.t !== "bq")) this.mal("se esperaba un nombre"); this.i++; return t.v; },
  nombreBD: function () { var a = this.nombre(); if (this.si(".")) return { bd: a, n: this.nombre() }; return { bd: null, n: a }; },
  columnas: function () { var l = []; this.pide("("); do { l.push(this.nombre()); if (this.si("(")) { this.i++; this.pide(")"); } if (!this.si("ASC")) this.si("DESC"); } while (this.si(",")); this.pide(")"); return l; },
  parentesis: function () { this.pide("("); var d = 1, a = this.ver(), b = a; while (!this.fin()) { var t = this.ver(); if (t.v === "(" && t.t === "sym") d++; if (t.v === ")" && t.t === "sym") d--; if (!d) { this.i++; return this.sql.slice(a.a, b.b); } b = t; this.i++; } this.mal("falta )"); },
  siNoExiste: function () { if (this.si("IF")) { this.pide("NOT", "EXISTS"); return true; } return false; },
  siExiste: function () { if (this.si("IF")) { this.pide("EXISTS"); return true; } return false; },
  acabado: function () { if (!this.fin()) this.mal(); }
};

/* ---------- Tipos y columnas ---------- */
var ENTEROS = { TINYINT: [-128, 127, 255], SMALLINT: [-32768, 32767, 65535], MEDIUMINT: [-8388608, 8388607, 16777215], INT: [-2147483648, 2147483647, 4294967295], BIGINT: [-9007199254740991, 9007199254740991, 9007199254740991] };
var TIPOS = "TINYINT SMALLINT MEDIUMINT INT INTEGER BIGINT BIT BOOLEAN BOOL DECIMAL NUMERIC FLOAT DOUBLE REAL CHAR VARCHAR BINARY VARBINARY TINYTEXT TEXT MEDIUMTEXT LONGTEXT TINYBLOB BLOB MEDIUMBLOB LONGBLOB DATE DATETIME TIMESTAMP TIME YEAR ENUM SET JSON".split(" ");
function esEntero(c) { return !!ENTEROS[c.tipo]; }
function esTexto(c) { return /CHAR|TEXT|ENUM|SET|JSON/.test(c.tipo); }
function tipoTexto(c) {
  var s = c.tipo.toLowerCase();
  if (c.args) s += "(" + (c.tipo === "ENUM" || c.tipo === "SET" ? c.args.map(lit).join(",") : c.args.join(",")) + ")";
  return s + (c.unsigned ? " unsigned" : "");
}
function valorDefecto(cur) {
  var t = cur.ver(), signo = "";
  if (!t) cur.mal("falta el valor de DEFAULT");
  if (cur.si("NULL")) return { k: "null" };
  if (cur.si("CURRENT_TIMESTAMP") || cur.si("NOW")) { if (cur.si("(")) cur.pide(")"); return { k: "now" }; }
  if (cur.si("CURRENT_DATE")) { if (cur.si("(")) cur.pide(")"); return { k: "hoy" }; }
  if (cur.si("TRUE")) return { k: "num", v: 1 };
  if (cur.si("FALSE")) return { k: "num", v: 0 };
  if (cur.si("-")) signo = "-";
  t = cur.ver();
  if (t && t.t === "num") { cur.i++; return { k: "num", v: Number(signo + t.v) }; }
  if (t && t.t === "str" && !signo) { cur.i++; return { k: "str", v: t.v }; }
  cur.mal("valor de DEFAULT no válido (el texto va entre comillas)");
}
function defColumna(cur, def, avisos) {
  var c = { n: cur.nombre(), tipo: null, args: null, unsigned: false, notNull: false, def: null, auto: false };
  var t = cur.ver(); if (!t || t.t !== "id") cur.mal("falta el tipo de la columna «" + c.n + "»");
  c.tipo = t.v.toUpperCase(); cur.i++;
  if (TIPOS.indexOf(c.tipo) < 0) throw ErrorSQL(1064, "Tipo de dato desconocido «" + t.v + "» en la columna «" + c.n + "».");
  if (c.tipo === "INTEGER") c.tipo = "INT";
  if (c.tipo === "NUMERIC") c.tipo = "DECIMAL";
  if (c.tipo === "BOOLEAN" || c.tipo === "BOOL") { c.tipo = "TINYINT"; c.args = [1]; }
  if (c.tipo === "DOUBLE") cur.si("PRECISION");
  if (cur.si("(")) { c.args = []; do { var a = cur.ver(); if (!a || (a.t !== "num" && a.t !== "str")) cur.mal("argumento de tipo no válido"); c.args.push(a.t === "num" ? Number(a.v) : a.v); cur.i++; } while (cur.si(",")); cur.pide(")"); }
  if ((c.tipo === "VARCHAR" || c.tipo === "VARBINARY") && !c.args) throw ErrorSQL(1064, "VARCHAR necesita una longitud: " + c.n + " VARCHAR(50).");
  if ((c.tipo === "ENUM" || c.tipo === "SET") && !c.args) throw ErrorSQL(1064, c.tipo + " necesita la lista de valores.");
  if (c.tipo === "CHAR" && c.args && c.args[0] > 255) throw ErrorSQL(1074, "CHAR admite como máximo 255 caracteres.");
  while (!cur.fin() && !cur.es(",") && !cur.es(")") && !cur.es("FIRST") && !cur.es("AFTER")) {
    if (cur.si("UNSIGNED")) c.unsigned = true;
    else if (cur.si("SIGNED") || cur.si("ZEROFILL")) continue;
    else if (cur.si("CHARACTER", "SET") || cur.si("COLLATE") || cur.si("CHARSET")) cur.nombre();
    else if (cur.si("NOT", "NULL")) c.notNull = true;
    else if (cur.si("NULL")) c.nul = true;
    else if (cur.si("DEFAULT")) c.def = valorDefecto(cur);
    else if (cur.si("ON", "UPDATE", "CURRENT_TIMESTAMP")) { if (cur.si("(")) cur.pide(")"); }
    else if (cur.si("AUTO_INCREMENT")) c.auto = true;
    else if (cur.si("PRIMARY", "KEY") || cur.si("KEY")) def.pkNueva = (def.pkNueva || []).concat(c.n);
    else if (cur.si("UNIQUE")) { cur.si("KEY"); def.uniques.push({ n: nombreLibre(def, c.n), cols: [c.n] }); }
    else if (cur.si("COMMENT")) cur.i++;
    else if (cur.si("CHECK")) def.checks.push({ n: def.n + "_chk_" + (def.checks.length + 1), expr: cur.parentesis() });
    else if (cur.si("REFERENCES")) { cur.nombre(); if (cur.es("(")) cur.columnas(); reglasFK(cur); avisos.push("MySQL ignora un REFERENCES escrito junto a la columna «" + c.n + "»: usa FOREIGN KEY (...) REFERENCES al final."); }
    else cur.mal("no esperado en la columna «" + c.n + "»");
  }
  if (c.def && c.def.k === "null" && c.notNull) throw ErrorSQL(1067, "Valor por defecto no válido para «" + c.n + "» (es NOT NULL).");
  if (c.def && c.def.k !== "null" && /TEXT|BLOB|JSON/.test(c.tipo)) throw ErrorSQL(1101, "La columna «" + c.n + "» (" + c.tipo + ") no admite DEFAULT.");
  if (c.def && c.def.k === "str" && c.tipo === "ENUM" && c.args.map(min).indexOf(min(c.def.v)) < 0) throw ErrorSQL(1067, "El DEFAULT de «" + c.n + "» no está en la lista del ENUM.");
  return c;
}
function reglasFK(cur) {
  var r = { onDelete: null, onUpdate: null };
  while (cur.es("ON")) {
    cur.i++;
    var cual = cur.si("DELETE") ? "onDelete" : cur.si("UPDATE") ? "onUpdate" : cur.mal("se esperaba DELETE o UPDATE");
    if (cur.si("CASCADE")) r[cual] = "CASCADE";
    else if (cur.si("SET", "NULL")) r[cual] = "SET NULL";
    else if (cur.si("RESTRICT")) r[cual] = "RESTRICT";
    else if (cur.si("NO", "ACTION")) r[cual] = "NO ACTION";
    else cur.mal("acción no válida: CASCADE, SET NULL, RESTRICT o NO ACTION");
  }
  return r;
}
function claves(def) { return def.uniques.concat(def.indices); }
function nombreLibre(def, base) {
  var n = base, k = 2;
  while (claves(def).some(function (x) { return min(x.n) === min(n); })) n = base + "_" + k++;
  return n;
}
function ponClave(lista, def, nombre, cols) {
  if (nombre && claves(def).some(function (x) { return min(x.n) === min(nombre); })) throw ErrorSQL(1061, "Ya existe una clave llamada «" + nombre + "».");
  lista.push({ n: nombre || nombreLibre(def, cols[0]), cols: cols });
}
/* Una restricción o clave escrita en su propia línea. Devuelve false si lo que viene es una columna. */
function restriccion(cur, def) {
  var nom = null;
  if (cur.si("CONSTRAINT")) {
    var t = cur.ver();
    if (t && t.t === "str") throw ErrorSQL(1064, "El nombre de una restricción no va entre comillas simples: escribe CONSTRAINT " + t.v + " (o `" + t.v + "`).");
    if (!cur.es("PRIMARY") && !cur.es("UNIQUE") && !cur.es("FOREIGN") && !cur.es("CHECK")) nom = cur.nombre();
  }
  if (cur.si("PRIMARY", "KEY")) { def.pkNueva = (def.pkNueva || []).concat(cur.columnas()); return true; }
  if (cur.si("UNIQUE")) { if (!cur.si("KEY")) cur.si("INDEX"); if (!cur.es("(")) nom = cur.nombre(); ponClave(def.uniques, def, nom, cur.columnas()); return true; }
  if (cur.si("FOREIGN", "KEY")) {
    var idx = null; if (!cur.es("(")) idx = cur.nombre();
    var cols = cur.columnas(); cur.pide("REFERENCES");
    var ref = cur.nombre(), rc = cur.columnas(), r = reglasFK(cur);
    var n = nom || idx, k = 1;
    if (!n) { do n = def.n + "_ibfk_" + k++; while (def.fks.some(function (f) { return min(f.n) === min(n); })); }
    def.fks.push({ n: n, cols: cols, ref: ref, refCols: rc, onDelete: r.onDelete, onUpdate: r.onUpdate });
    return true;
  }
  if (cur.si("CHECK")) { def.checks.push({ n: nom || def.n + "_chk_" + (def.checks.length + 1), expr: cur.parentesis() }); return true; }
  if (nom) cur.mal("tras CONSTRAINT va PRIMARY KEY, UNIQUE, FOREIGN KEY o CHECK");
  if (cur.es("KEY") || cur.es("INDEX")) { cur.i++; var ni = cur.es("(") ? null : cur.nombre(); ponClave(def.indices, def, ni, cur.columnas()); return true; }
  return false;
}
function col(def, n) { for (var i = 0; i < def.cols.length; i++) if (min(def.cols[i].n) === min(n)) return def.cols[i]; return null; }
function pideCol(def, n) { var c = col(def, n); if (!c) throw ErrorSQL(1072, "La columna «" + n + "» no existe en la tabla «" + def.n + "»."); return c; }
function tabla(bd, n) { for (var k in bd.tablas) if (min(k) === min(n)) return bd.tablas[k]; return null; }

/* Comprueba que una tabla sea coherente; se llama tras CREATE y ALTER. */
function valida(def, bd, fkChecks) {
  var vistos = {};
  if (!def.cols.length) throw ErrorSQL(1113, "La tabla necesita al menos una columna.");
  def.cols.forEach(function (c) { if (vistos[min(c.n)]) throw ErrorSQL(1060, "Columna repetida «" + c.n + "»."); vistos[min(c.n)] = 1; });
  if (def.pkNueva) {
    if (def.pk.length || def.pkNueva.length !== new Set(def.pkNueva.map(min)).size) throw ErrorSQL(1068, "Solo puede haber una clave primaria (para una compuesta: PRIMARY KEY (a, b)).");
    var porColumna = def.pkNueva; delete def.pkNueva; def.pk = porColumna;
  }
  def.pk = def.pk.map(function (n) { var c = pideCol(def, n); c.notNull = true; if (c.def && c.def.k === "null") c.def = null; return c.n; });
  claves(def).forEach(function (u) { u.cols = u.cols.map(function (n) { return pideCol(def, n).n; }); });
  var autos = def.cols.filter(function (c) { return c.auto; });
  if (autos.length) {
    if (autos.length > 1 || def.pk.indexOf(autos[0].n) !== 0) throw ErrorSQL(1075, "Solo puede haber un AUTO_INCREMENT y tiene que ser la clave primaria (o su primera columna).");
    if (!esEntero(autos[0])) throw ErrorSQL(1063, "AUTO_INCREMENT solo vale para columnas enteras.");
    if (def.pk.length > 1) throw ErrorSQL(1235, "Este IDE solo admite AUTO_INCREMENT en una clave primaria de una columna.");
  }
  def.fks.forEach(function (f) {
    var ref = min(f.ref) === min(def.n) ? def : tabla(bd, f.ref);
    f.cols = f.cols.map(function (n) { return pideCol(def, n).n; });
    if (f.cols.length !== f.refCols.length) throw ErrorSQL(1239, "La clave ajena «" + f.n + "» tiene distinto número de columnas a cada lado.");
    if (!ref) { if (fkChecks) throw ErrorSQL(1824, "No se puede abrir la tabla referenciada «" + f.ref + "». Créala antes (primero la tabla padre)."); return; }
    f.ref = ref.n;
    f.refCols = f.refCols.map(function (n) { return pideCol(ref, n).n; });
    var igual = function (a) { return a.length >= f.refCols.length && f.refCols.every(function (x, i) { return a[i] === x; }); };
    var exacta = function (a) { return a.length === f.refCols.length && igual(a); };
    if (!exacta(ref.pk) && !ref.uniques.some(function (u) { return exacta(u.cols); })) throw ErrorSQL(1822, "La columna referenciada «" + ref.n + "(" + f.refCols.join(", ") + ")» tiene que ser PRIMARY KEY o UNIQUE.");
    f.cols.forEach(function (n, i) {
      var h = col(def, n), p = col(ref, f.refCols[i]);
      var fam = function (c) { return esEntero(c) ? c.tipo + (c.unsigned ? "U" : "") : /CHAR/.test(c.tipo) ? "TXT" : c.tipo; };
      if (fam(h) !== fam(p)) throw ErrorSQL(3780, "Tipos incompatibles en «" + f.n + "»: " + h.n + " es " + tipoTexto(h) + " y " + ref.n + "." + p.n + " es " + tipoTexto(p) + ". Deben ser iguales (también UNSIGNED).");
      if ((f.onDelete === "SET NULL" || f.onUpdate === "SET NULL") && h.notNull) throw ErrorSQL(1830, "«" + h.n + "» es NOT NULL: no se puede usar SET NULL en «" + f.n + "».");
      if (h.auto) throw ErrorSQL(1215, "Una clave ajena no puede ser AUTO_INCREMENT.");
    });
  });
}

function nuevaDef(n) { return { n: n, cols: [], pk: [], uniques: [], indices: [], fks: [], checks: [], auto: 1 }; }

/* ---------- Traducción a SQLite ---------- */
function ddlSqlite(def) {
  var partes = [], serial = def.pk.length === 1 && col(def, def.pk[0]).auto;
  def.cols.forEach(function (c, i) {
    var s = q(c.n) + " ", chk = [];
    var ck = function (tipo, expr) { chk.push("CONSTRAINT " + q("c~" + tipo + "~" + c.n) + " CHECK(" + expr + ")"); };
    var N = q(c.n);
    if (esEntero(c) || c.tipo === "BIT" || c.tipo === "YEAR") {
      s += "INTEGER";
      if (esEntero(c)) { var r = ENTEROS[c.tipo]; ck("ent", N + " IS NULL OR typeof(" + N + ")='integer'"); ck("rango", N + " IS NULL OR " + N + " BETWEEN " + (c.unsigned ? 0 : r[0]) + " AND " + (c.unsigned ? r[2] : r[1])); }
    } else if (/DECIMAL|FLOAT|DOUBLE|REAL/.test(c.tipo)) { s += "REAL"; ck("num", N + " IS NULL OR typeof(" + N + ") IN ('real','integer')"); if (c.unsigned) ck("rango", N + " IS NULL OR " + N + ">=0"); }
    else if (/BLOB|BINARY/.test(c.tipo)) s += "BLOB";
    else { s += "TEXT COLLATE NOCASE"; }
    if (/CHAR/.test(c.tipo)) ck("largo", N + " IS NULL OR length(" + N + ")<=" + (c.args ? c.args[0] : 1));
    if (c.tipo === "ENUM") ck("enum", N + " IS NULL OR " + N + " COLLATE NOCASE IN (" + c.args.map(lit).join(",") + ")");
    if (c.tipo === "DATE") ck("fecha", N + " IS NULL OR " + N + " IS date(" + N + ")");
    if (c.tipo === "DATETIME" || c.tipo === "TIMESTAMP") ck("fecha", N + " IS NULL OR datetime(" + N + ") IS NOT NULL");
    if (serial && c.n === def.pk[0]) s += " PRIMARY KEY AUTOINCREMENT";
    if (c.notNull) s += " NOT NULL";
    if (c.def) s += " DEFAULT " + (c.def.k === "null" ? "NULL" : c.def.k === "now" ? "(datetime('now','localtime'))" : c.def.k === "hoy" ? "(date('now','localtime'))" : lit(c.def.v));
    partes.push(s + (chk.length ? " " + chk.join(" ") : ""));
  });
  if (def.pk.length && !serial) partes.push("PRIMARY KEY(" + def.pk.map(q).join(",") + ")");
  def.uniques.forEach(function (u) { partes.push("CONSTRAINT " + q(u.n) + " UNIQUE(" + u.cols.map(q).join(",") + ")"); });
  def.fks.forEach(function (f) { partes.push("FOREIGN KEY(" + f.cols.map(q).join(",") + ") REFERENCES " + q(f.ref) + "(" + f.refCols.map(q).join(",") + ")" + (f.onDelete ? " ON DELETE " + f.onDelete : "") + (f.onUpdate ? " ON UPDATE " + f.onUpdate : "")); });
  def.checks.forEach(function (k) { partes.push("CONSTRAINT " + q(k.n) + " CHECK(" + k.expr.replace(/`/g, '"') + ")"); });
  return "CREATE TABLE " + q(def.n) + "(" + partes.join(", ") + ")";
}

function createTexto(def) {
  var l = def.cols.map(function (c) {
    var s = "  " + bq(c.n) + " " + tipoTexto(c) + (c.notNull ? " NOT NULL" : "");
    if (c.def) s += " DEFAULT " + (c.def.k === "null" ? "NULL" : c.def.k === "now" ? "CURRENT_TIMESTAMP" : c.def.k === "hoy" ? "(CURRENT_DATE)" : lit(c.def.v));
    return s + (c.auto ? " AUTO_INCREMENT" : "");
  });
  var cs = function (a) { return a.map(bq).join(","); };
  if (def.pk.length) l.push("  PRIMARY KEY (" + cs(def.pk) + ")");
  def.uniques.forEach(function (u) { l.push("  UNIQUE KEY " + bq(u.n) + " (" + cs(u.cols) + ")"); });
  def.indices.forEach(function (u) { l.push("  KEY " + bq(u.n) + " (" + cs(u.cols) + ")"); });
  def.fks.forEach(function (f) { l.push("  CONSTRAINT " + bq(f.n) + " FOREIGN KEY (" + cs(f.cols) + ") REFERENCES " + bq(f.ref) + " (" + cs(f.refCols) + ")" + (f.onDelete ? " ON DELETE " + f.onDelete : "") + (f.onUpdate ? " ON UPDATE " + f.onUpdate : "")); });
  def.checks.forEach(function (k) { l.push("  CONSTRAINT " + bq(k.n) + " CHECK (" + k.expr + ")"); });
  return "CREATE TABLE " + bq(def.n) + " (\n" + l.join(",\n") + "\n)";
}

/* ---------- Motor ---------- */
function Motor(SQL) { this.SQL = SQL; this.reinicia(); }
Motor.prototype.reinicia = function () { this.bds = {}; this.actual = null; this.fk = true; this.usuarios = [{ u: "root", h: "localhost", clave: "", grants: [{ priv: "ALL PRIVILEGES", obj: "*.*", opt: true }] }]; };
Motor.prototype.sqlite = function () {
  var d = new this.SQL.Database(), p = function (x) { return x == null ? null : x; };
  var ahora = function () { var f = new Date(); return new Date(f - f.getTimezoneOffset() * 60000).toISOString().replace("T", " ").slice(0, 19); };
  d.create_function("now", function () { return ahora(); });
  d.create_function("curdate", function () { return ahora().slice(0, 10); });
  d.create_function("year", function (x) { return x ? Number(String(x).slice(0, 4)) : null; });
  d.create_function("month", function (x) { return x ? Number(String(x).slice(5, 7)) : null; });
  d.create_function("day", function (x) { return x ? Number(String(x).slice(8, 10)) : null; });
  var une = function (a) { return a.some(function (x) { return p(x) === null; }) ? null : a.join(""); };
  d.create_function("concat2", function (a, b) { return une([a, b]); });
  return d;
};
Motor.prototype.bd = function (n) { for (var k in this.bds) if (min(k) === min(n)) return this.bds[k]; return null; };
Motor.prototype.usa = function (nombre) {
  var b = nombre ? this.bd(nombre) : this.actual && this.bd(this.actual);
  if (!b) { if (nombre) throw ErrorSQL(1049, "La base de datos «" + nombre + "» no existe."); throw ErrorSQL(1046, "No has elegido base de datos. Ejecuta antes USE nombre_bd;"); }
  return b;
};
Motor.prototype.pideTabla = function (b, n) { var t = tabla(b, n); if (!t) throw ErrorSQL(1146, "La tabla «" + b.n + "." + n + "» no existe."); return t; };
Motor.prototype.filas = function (b, n) {
  var r = b.sq.exec("SELECT * FROM " + q(n));
  return r.length ? { c: r[0].columns, v: r[0].values } : { c: [], v: [] };
};
function secuencias(sq) { var o = {}; try { var r = sq.exec("SELECT name,seq FROM sqlite_sequence"); if (r.length) r[0].values.forEach(function (f) { o[f[0]] = f[1]; }); } catch (e) {} return o; }
function ponSecuencia(sq, t, v) { sq.run("DELETE FROM sqlite_sequence WHERE name=?", [t]); sq.run("INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)", [t, v]); }

/* Vuelve a construir la base de datos con las definiciones nuevas y traspasa las filas. Si algo falla, no cambia nada. */
Motor.prototype.reconstruye = function (b, tablas, datos, compruebaFK) {
  var sq = this.sqlite(), self = this, k;
  try {
    sq.run("PRAGMA foreign_keys=OFF");
    for (k in tablas) sq.run(ddlSqlite(tablas[k]));
    for (k in tablas) {
      var d = datos[k]; if (!d || !d.v.length) continue;
      var st = sq.prepare("INSERT INTO " + q(k) + "(" + d.c.map(q).join(",") + ") VALUES(" + d.c.map(function () { return "?"; }).join(",") + ")");
      try { d.v.forEach(function (f) { st.run(f); }); }
      catch (e) { throw self.traduce(e, "ALTER", tablas[k]); }
      finally { st.free(); }
    }
    var seq = secuencias(b.sq);
    for (k in tablas) {
      var def = tablas[k], v = Math.max(def.auto - 1, seq[def.antes || k] || 0);
      if (v > 0 && def.pk.length === 1 && col(def, def.pk[0]).auto) ponSecuencia(sq, k, Math.max(v, secuencias(sq)[k] || 0));
      delete def.antes;
    }
    if (compruebaFK && this.fk) {
      var mal = [];
      try { mal = sq.exec("PRAGMA foreign_key_check"); } catch (e) { throw ErrorSQL(1822, "Alguna clave ajena no encaja con su tabla referenciada."); }
      if (mal.length) throw ErrorSQL(1452, "Hay filas en «" + mal[0].values[0][0] + "» que apuntan a un valor que no existe en «" + mal[0].values[0][2] + "».");
    }
  } catch (e) { sq.close(); throw e; }
  sq.run("PRAGMA foreign_keys=" + (this.fk ? "ON" : "OFF"));
  b.sq.close(); b.sq = sq; b.tablas = tablas;
};
Motor.prototype.datos = function (b) { var o = {}; for (var k in b.tablas) o[k] = this.filas(b, k); return o; };

Motor.prototype.traduce = function (e, verbo, def) {
  var m = String(e.message || e), x;
  if (e.mysql) return e;
  if ((x = /UNIQUE constraint failed: (.*)/.exec(m))) return ErrorSQL(1062, "Valor duplicado en " + x[1] + " (clave primaria o UNIQUE).");
  if ((x = /NOT NULL constraint failed: (.*)/.exec(m))) return ErrorSQL(1048, "La columna " + x[1] + " no puede ser NULL (es NOT NULL o forma parte de la clave primaria).");
  if ((x = /CHECK constraint failed: (.*)/.exec(m))) {
    var p = x[1].split("~");
    if (p[0] !== "c") return ErrorSQL(3819, "No se cumple la restricción CHECK «" + x[1] + "».");
    var t = { largo: "Data too long: texto demasiado largo", enum: "Data truncated: valor no permitido por el ENUM", ent: "Incorrect integer value: no es un número entero", num: "Incorrect decimal value: no es un número", rango: "Out of range: valor fuera de rango", fecha: "Incorrect date value: usa 'AAAA-MM-DD' o 'AAAA-MM-DD HH:MM:SS'" }[p[1]];
    return ErrorSQL(p[1] === "largo" ? 1406 : p[1] === "rango" ? 1264 : 1265, t + " en la columna «" + p[2] + "».");
  }
  if (/FOREIGN KEY constraint failed/.test(m)) return ErrorSQL(verbo === "DELETE" || verbo === "DROP" ? 1451 : 1452, verbo === "DELETE" ? "No se puede borrar: hay filas de otra tabla que la referencian (integridad referencial)." : "La clave ajena apunta a un valor que no existe en la tabla referenciada (o hay filas que dependen del valor antiguo).");
  if ((x = /no such table: (.*)/.exec(m))) return ErrorSQL(1146, "La tabla «" + x[1].replace(/^main\./, "") + "» no existe.");
  if ((x = /no such column: (.*)/.exec(m)) || (x = /has no column named (.*)/.exec(m))) return ErrorSQL(1054, "Columna desconocida «" + x[1] + "».");
  if ((x = /(\d+) values for (\d+) columns|table .* has \d+ columns but \d+ values/.exec(m))) return ErrorSQL(1136, "El número de valores no coincide con el número de columnas.");
  if (/ambiguous column/.test(m)) return ErrorSQL(1052, "Columna ambigua: escribe tabla.columna. (" + m + ")");
  return ErrorSQL(1064, m);
};

/* Consultas y cambios de datos: se pasan a SQLite adaptando lo que se escribe distinto. */
Motor.prototype.dml = function (cur, verbo) {
  var self = this, b = null, k = cur.k, out = "", i, t;
  for (i = 0; i < k.length; i++) {
    t = k[i];
    var sig = k[i + 1], v = t.v, U = t.t === "id" ? v.toUpperCase() : "";
    if (t.t === "str") v = lit(t.v);
    else if (t.t === "bq") v = q(t.v);
    else if (t.t === "id" && sig && sig.v === "." && k[i + 2] && this.bd(t.v)) { b = this.bd(t.v); i++; continue; }
    else if (U === "IF" && sig && sig.v === "(") v = "iif";
    else if ((U === "CURRENT_TIMESTAMP" || U === "CURRENT_DATE") && !(sig && sig.v === "(")) v = U === "CURRENT_DATE" ? "curdate()" : "now()";
    else if (U === "TRUE") v = "1"; else if (U === "FALSE") v = "0";
    else if (U === "IGNORE" && k[i - 1] && k[i - 1].v.toUpperCase() === "INSERT") v = "OR IGNORE";
    else if (U === "CONCAT" && sig && sig.v === "(") {
      var d = 0, partes = [""], j = i + 1;
      for (; j < k.length; j++) { var y = k[j].t === "sym" ? k[j].v : ""; if (y === "(") d++; else if (y === ")") { d--; if (!d) break; } if (y === "," && d === 1) { partes.push(""); continue; } if (j > i + 1) partes[partes.length - 1] += " " + (k[j].t === "str" ? lit(k[j].v) : k[j].t === "bq" ? q(k[j].v) : k[j].v); }
      v = partes.reduce(function (a, p) { return a === null ? p : "concat2(" + a + "," + p + ")"; }, null); i = j;
    }
    var pegado = out && t.a === (k[i - 1] || {}).b && /^[.(),]/.test(t.v);
    out += (out && !pegado && !/\.$/.test(out) ? " " : "") + v;
  }
  b = b || this.usa();
  try {
    if (verbo === "SELECT" || verbo === "WITH") {
      var st = b.sq.prepare(out), filas = [];
      try { while (st.step()) filas.push(st.get()); return { tipo: "filas", columnas: st.getColumnNames(), filas: filas, mensaje: filas.length + (filas.length === 1 ? " fila" : " filas") }; }
      finally { st.free(); }
    }
    b.sq.run(out);
    var n = b.sq.getRowsModified();
    return { tipo: "ok", mensaje: n + (n === 1 ? " fila afectada" : " filas afectadas") };
  } catch (e) { throw self.traduce(e, verbo === "TRUNCATE" ? "DELETE" : verbo); }
};

Motor.prototype.crearTabla = function (cur, avisos) {
  var si = cur.siNoExiste(), nb = cur.nombreBD(), b = this.usa(nb.bd);
  if (tabla(b, nb.n)) { if (si) { cur.i = cur.k.length; return { tipo: "ok", mensaje: "La tabla «" + nb.n + "» ya existía: no se ha cambiado." }; } throw ErrorSQL(1050, "La tabla «" + nb.n + "» ya existe."); }
  if (cur.si("LIKE")) { var o = clon(this.pideTabla(b, cur.nombre())); o.n = nb.n; o.fks = []; o.auto = 1; b.sq.run(ddlSqlite(o)); b.tablas[o.n] = o; return { tipo: "ok", mensaje: "Tabla «" + nb.n + "» creada." }; }
  var def = nuevaDef(nb.n);
  cur.pide("(");
  do {
    if (cur.es(")")) cur.mal("sobra una coma antes del paréntesis de cierre");
    if (!restriccion(cur, def)) def.cols.push(defColumna(cur, def, avisos));
  } while (cur.si(","));
  if (!cur.si(")")) cur.mal("falta una coma entre dos líneas o el paréntesis de cierre");
  while (!cur.fin()) {
    if (cur.si("AUTO_INCREMENT")) { cur.si("="); def.auto = Number(cur.ver().v) || 1; cur.i++; }
    else if (cur.si("ENGINE") || cur.si("DEFAULT") || cur.si("CHARSET") || cur.si("COLLATE") || cur.si("CHARACTER", "SET") || cur.si("COMMENT") || cur.si("CHARACTER") || cur.si("SET")) { cur.si("="); if (!cur.es("CHARSET") && !cur.es("COLLATE") && !cur.es("CHARACTER")) cur.i++; }
    else cur.mal();
  }
  valida(def, b, this.fk);
  try { b.sq.run(ddlSqlite(def)); } catch (e) { throw this.traduce(e, "CREATE"); }
  if (def.auto > 1) ponSecuencia(b.sq, def.n, def.auto - 1);
  b.tablas[def.n] = def;
  return { tipo: "ok", mensaje: "Tabla «" + def.n + "» creada." };
};

Motor.prototype.alterTabla = function (cur, avisos) {
  var nb = cur.nombreBD(), b = this.usa(nb.bd), orig = this.pideTabla(b, nb.n);
  var tablas = clon(b.tablas), def = tablas[orig.n], datos = this.datos(b), d = datos[orig.n], self = this, nombreFinal = def.n, nuevaFK = false;
  def.antes = orig.n;
  function renombraCol(viejo, nuevo) {
    var cambia = function (a) { return a.map(function (x) { return x === viejo ? nuevo : x; }); };
    def.pk = cambia(def.pk); claves(def).forEach(function (u) { u.cols = cambia(u.cols); });
    def.fks.forEach(function (f) { f.cols = cambia(f.cols); });
    for (var k in tablas) tablas[k].fks.forEach(function (f) { if (f.ref === orig.n) f.refCols = cambia(f.refCols); });
    d.c = cambia(d.c);
  }
  function coloca(c, quitar) {
    var pos = def.cols.length;
    if (quitar >= 0) { def.cols.splice(quitar, 1); pos = quitar; }
    if (cur.si("FIRST")) pos = 0; else if (cur.si("AFTER")) pos = def.cols.indexOf(pideCol(def, cur.nombre())) + 1;
    def.cols.splice(pos, 0, c);
  }
  function quitaClave(lista, n) { var i = lista.findIndex(function (x) { return min(x.n) === min(n); }); if (i >= 0) lista.splice(i, 1); return i >= 0; }
  do {
    if (cur.si("ADD")) {
      var antesFK = def.fks.length, antesPK = def.pk.length;
      if (restriccion(cur, def)) {
        if (def.pkNueva && antesPK) throw ErrorSQL(1068, "La tabla ya tiene clave primaria. Quítala antes con DROP PRIMARY KEY.");
        if (def.fks.length > antesFK) { nuevaFK = true; var nf = def.fks[def.fks.length - 1]; if (def.fks.slice(0, -1).some(function (f) { return min(f.n) === min(nf.n); })) throw ErrorSQL(1826, "Ya existe una clave ajena llamada «" + nf.n + "»."); }
      } else {
        cur.si("COLUMN");
        var varias = cur.si("(");
        do {
          var c = defColumna(cur, def, avisos);
          if (col(def, c.n)) throw ErrorSQL(1060, "La columna «" + c.n + "» ya existe.");
          coloca(c, -1);
          /* Las filas que ya había reciben el DEFAULT o, si es NOT NULL, el valor vacío del tipo. */
          var relleno = c.def && c.def.k === "num" ? c.def.v : c.def && c.def.k === "str" ? c.def.v : !c.notNull || c.auto ? null : esEntero(c) || /DECIMAL|FLOAT|DOUBLE/.test(c.tipo) ? 0 : c.tipo === "ENUM" ? c.args[0] : c.tipo === "DATE" ? "1000-01-01" : /TIME/.test(c.tipo) ? "1000-01-01 00:00:00" : "";
          d.c.push(c.n); d.v.forEach(function (f, i) { f.push(c.auto ? i + 1 : relleno); });
        } while (varias && cur.si(","));
        if (varias) cur.pide(")");
      }
    } else if (cur.si("MODIFY") || cur.es("CHANGE")) {
      var cambia = cur.si("CHANGE"); cur.si("COLUMN");
      var viejo = cambia ? pideCol(def, cur.nombre()).n : null;
      var nc = defColumna(cur, def, avisos), ac = pideCol(def, viejo || nc.n), i = def.cols.indexOf(ac);
      if (viejo && nc.n !== ac.n) { if (col(def, nc.n) && col(def, nc.n) !== ac) throw ErrorSQL(1060, "La columna «" + nc.n + "» ya existe."); renombraCol(ac.n, nc.n); } else nc.n = ac.n;
      if (def.pk.indexOf(nc.n) >= 0) nc.notNull = true;
      coloca(nc, i);
    } else if (cur.si("DROP")) {
      if (cur.si("PRIMARY", "KEY")) {
        if (!def.pk.length) throw ErrorSQL(1091, "La tabla no tiene clave primaria.");
        if (def.cols.some(function (c) { return c.auto; })) throw ErrorSQL(1075, "No puedes quitar la clave primaria de una columna AUTO_INCREMENT. Quítale antes el AUTO_INCREMENT con MODIFY.");
        def.pk = [];
      } else if (cur.si("FOREIGN", "KEY")) { var nfk = cur.nombre(); if (!quitaClave(def.fks, nfk)) throw ErrorSQL(1091, "No existe la clave ajena «" + nfk + "». Mira su nombre con SHOW CREATE TABLE " + def.n + ";"); }
      else if (cur.si("INDEX") || cur.si("KEY")) { var ni = cur.nombre(); if (!quitaClave(def.uniques, ni) && !quitaClave(def.indices, ni)) throw ErrorSQL(1091, "No existe el índice «" + ni + "»."); }
      else if (cur.si("CONSTRAINT") || cur.si("CHECK")) { var nk = cur.nombre(); if (!quitaClave(def.checks, nk) && !quitaClave(def.fks, nk) && !quitaClave(def.uniques, nk)) throw ErrorSQL(3940, "No existe la restricción «" + nk + "»."); }
      else {
        cur.si("COLUMN");
        var dc = pideCol(def, cur.nombre()), j = def.cols.indexOf(dc), x = d.c.indexOf(dc.n);
        if (def.cols.length === 1) throw ErrorSQL(1090, "No puedes borrar todas las columnas: usa DROP TABLE.");
        if (def.fks.some(function (f) { return f.cols.indexOf(dc.n) >= 0; })) throw ErrorSQL(1828, "«" + dc.n + "» es clave ajena: borra antes la restricción con DROP FOREIGN KEY.");
        for (var kk in tablas) if (tablas[kk].fks.some(function (f) { return f.ref === orig.n && f.refCols.indexOf(dc.n) >= 0; })) throw ErrorSQL(1829, "«" + dc.n + "» está referenciada por una clave ajena de «" + kk + "».");
        def.cols.splice(j, 1); d.c.splice(x, 1); d.v.forEach(function (f) { f.splice(x, 1); });
        var sin = function (a) { return a.filter(function (n) { return n !== dc.n; }); };
        def.pk = sin(def.pk);
        [def.uniques, def.indices].forEach(function (l) { for (var z = l.length - 1; z >= 0; z--) { l[z].cols = sin(l[z].cols); if (!l[z].cols.length) l.splice(z, 1); } });
      }
    } else if (cur.si("RENAME")) {
      if (cur.si("COLUMN")) { var a = pideCol(def, cur.nombre()); cur.pide("TO"); var nn = cur.nombre(); if (col(def, nn)) throw ErrorSQL(1060, "La columna «" + nn + "» ya existe."); renombraCol(a.n, nn); a.n = nn; }
      else { if (!cur.si("TO")) cur.si("AS"); nombreFinal = cur.nombre(); if (tabla(b, nombreFinal)) throw ErrorSQL(1050, "Ya existe la tabla «" + nombreFinal + "»."); }
    } else if (cur.si("AUTO_INCREMENT")) { cur.si("="); var va = cur.ver(); if (!va || va.t !== "num") cur.mal("falta el número"); cur.i++; def.auto = Number(va.v); }
    else cur.mal("en ALTER TABLE va ADD, MODIFY, CHANGE, DROP, RENAME o AUTO_INCREMENT");
  } while (cur.si(","));
  cur.acabado();
  if (nombreFinal !== def.n) {
    for (var t in tablas) tablas[t].fks.forEach(function (f) { if (f.ref === orig.n) f.ref = nombreFinal; });
    delete tablas[orig.n]; delete datos[orig.n]; def.n = nombreFinal; tablas[nombreFinal] = def; datos[nombreFinal] = d;
  }
  valida(def, { tablas: tablas }, this.fk);
  for (var o in tablas) if (tablas[o] !== def) valida(tablas[o], { tablas: tablas }, this.fk);
  self.reconstruye(b, tablas, datos, nuevaFK);
  return { tipo: "ok", mensaje: "Tabla «" + def.n + "» modificada." };
};

function tablaDe(columnas, filas) { return { tipo: "filas", columnas: columnas, filas: filas, mensaje: filas.length + (filas.length === 1 ? " fila" : " filas") }; }

Motor.prototype.una = function (sql) {
  var cur = new Cursor(lex(sql), sql), self = this, avisos = [], r;
  if (cur.fin()) return null;
  var verbo = (cur.ver().v || "").toUpperCase();
  var ok = function (m) { return { tipo: "ok", mensaje: m }; };
  r = (function () {
    if (cur.si("CREATE")) {
      if (cur.si("DATABASE") || cur.si("SCHEMA")) {
        var si = cur.siNoExiste(), n = cur.nombre();
        while (!cur.fin()) { if (!cur.si("DEFAULT") && !cur.si("CHARACTER", "SET") && !cur.si("CHARSET") && !cur.si("COLLATE") && !cur.si("=")) cur.mal(); if (!cur.es("CHARACTER") && !cur.es("CHARSET") && !cur.es("COLLATE")) cur.i++; }
        if (self.bd(n)) { if (si) return ok("La base de datos «" + n + "» ya existía."); throw ErrorSQL(1007, "La base de datos «" + n + "» ya existe."); }
        self.bds[n] = { n: n, sq: self.sqlite(), tablas: {} }; self.bds[n].sq.run("PRAGMA foreign_keys=" + (self.fk ? "ON" : "OFF"));
        return ok("Base de datos «" + n + "» creada. Para usarla: USE " + n + ";");
      }
      if (cur.si("TABLE")) return self.crearTabla(cur, avisos);
      if (cur.si("USER")) {
        var sn = cur.siNoExiste(), u = cuenta(cur), clave = "";
        if (cur.si("IDENTIFIED", "BY")) { var t = cur.ver(); if (!t || t.t !== "str") cur.mal("la contraseña va entre comillas"); clave = t.v; cur.i++; }
        cur.acabado();
        if (self.usuario(u)) { if (sn) return ok("El usuario ya existía."); throw ErrorSQL(1396, "El usuario " + u.u + "@" + u.h + " ya existe."); }
        self.usuarios.push({ u: u.u, h: u.h, clave: clave, grants: [] });
        return ok("Usuario '" + u.u + "'@'" + u.h + "' creado (sin privilegios todavía).");
      }
      var unico = cur.si("UNIQUE");
      if (cur.si("INDEX")) {
        var ni = cur.nombre(); cur.pide("ON"); var nb = cur.nombreBD(), cols = cur.columnas(); cur.acabado();
        var b = self.usa(nb.bd), tablas = clon(b.tablas), def = tablas[self.pideTabla(b, nb.n).n];
        ponClave(unico ? def.uniques : def.indices, def, ni, cols); valida(def, { tablas: tablas }, self.fk);
        self.reconstruye(b, tablas, self.datos(b), false);
        return ok("Índice «" + ni + "» creado.");
      }
      cur.mal("este IDE admite CREATE DATABASE, TABLE, INDEX y USER");
    }
    if (cur.si("USE")) { var nu = cur.nombre(); cur.acabado(); self.actual = self.usa(nu).n; return ok("Base de datos activa: " + self.actual); }
    if (cur.si("DROP")) {
      if (cur.si("DATABASE") || cur.si("SCHEMA")) {
        var e = cur.siExiste(), n2 = cur.nombre(); cur.acabado(); var b2 = self.bd(n2);
        if (!b2) { if (e) return ok("No existía."); throw ErrorSQL(1008, "La base de datos «" + n2 + "» no existe."); }
        b2.sq.close(); delete self.bds[b2.n]; if (self.actual === b2.n) self.actual = null; return ok("Base de datos «" + b2.n + "» borrada.");
      }
      if (cur.si("TABLE")) {
        var e3 = cur.siExiste(), lista = []; do lista.push(cur.nombreBD()); while (cur.si(",")); cur.acabado();
        var b3 = self.usa(lista[0].bd), borrar = [];
        lista.forEach(function (x) { var t = tabla(b3, x.n); if (t) borrar.push(t.n); else if (!e3) throw ErrorSQL(1051, "La tabla «" + x.n + "» no existe."); });
        if (!borrar.length) return ok("No había nada que borrar.");
        var tb = clon(b3.tablas), dt = self.datos(b3);
        if (self.fk) for (var k in tb) if (borrar.indexOf(k) < 0) tb[k].fks.forEach(function (f) { if (borrar.indexOf(f.ref) >= 0) throw ErrorSQL(3730, "No se puede borrar «" + f.ref + "»: la referencia la clave ajena «" + f.n + "» de «" + k + "». Borra antes la tabla hija o haz SET FOREIGN_KEY_CHECKS = 0;"); });
        borrar.forEach(function (k2) { delete tb[k2]; delete dt[k2]; });
        self.reconstruye(b3, tb, dt, false); return ok("Borrada: " + borrar.join(", "));
      }
      if (cur.si("USER")) { var e4 = cur.siExiste(), u4 = cuenta(cur); cur.acabado(); var o = self.usuario(u4); if (!o) { if (e4) return ok("No existía."); throw ErrorSQL(1396, "Ese usuario no existe."); } self.usuarios.splice(self.usuarios.indexOf(o), 1); return ok("Usuario borrado."); }
      if (cur.si("INDEX")) { var ix = cur.nombre(); cur.pide("ON"); var tn = cur.nombre(); cur.acabado(); return self.una("ALTER TABLE " + bq(tn) + " DROP INDEX " + bq(ix)); }
      cur.mal("DROP DATABASE, TABLE, INDEX o USER");
    }
    if (cur.si("ALTER")) { if (!cur.si("TABLE")) cur.mal("este IDE solo admite ALTER TABLE"); return self.alterTabla(cur, avisos); }
    if (cur.si("RENAME", "TABLE")) { var a1 = cur.nombre(); cur.pide("TO"); var a2 = cur.nombre(); cur.acabado(); return self.una("ALTER TABLE " + bq(a1) + " RENAME TO " + bq(a2)); }
    if (cur.si("TRUNCATE")) {
      cur.si("TABLE"); var tr = cur.nombreBD(); cur.acabado(); var b5 = self.usa(tr.bd), d5 = self.pideTabla(b5, tr.n);
      if (self.fk) for (var k5 in b5.tablas) if (k5 !== d5.n && b5.tablas[k5].fks.some(function (f) { return f.ref === d5.n; })) throw ErrorSQL(1701, "No se puede vaciar con TRUNCATE una tabla referenciada por «" + k5 + "».");
      b5.sq.run("DELETE FROM " + q(d5.n)); try { b5.sq.run("DELETE FROM sqlite_sequence WHERE name=?", [d5.n]); } catch (e5) {} d5.auto = 1; return ok("Tabla vaciada.");
    }
    if (cur.si("SET")) {
      if (cur.si("FOREIGN_KEY_CHECKS")) { cur.pide("="); var v = cur.ver(); if (!v || (v.v !== "0" && v.v !== "1")) cur.mal("0 o 1"); cur.i++; cur.acabado(); self.fk = v.v === "1"; for (var kb in self.bds) self.bds[kb].sq.run("PRAGMA foreign_keys=" + (self.fk ? "ON" : "OFF")); return ok("Comprobación de claves ajenas " + (self.fk ? "activada." : "desactivada.")); }
      return ok("Opción aceptada (no cambia nada en este IDE).");
    }
    if (cur.si("SHOW")) {
      if (cur.si("DATABASES") || cur.si("SCHEMAS")) return tablaDe(["Database"], Object.keys(self.bds).map(function (x) { return [x]; }));
      cur.si("FULL");
      if (cur.si("TABLES")) { var b6 = self.usa(cur.si("FROM") ? cur.nombre() : null); return tablaDe(["Tables_in_" + b6.n], Object.keys(b6.tablas).sort().map(function (x) { return [x]; })); }
      if (cur.si("CREATE", "TABLE")) { var s7 = cur.nombreBD(), t7 = self.pideTabla(self.usa(s7.bd), s7.n); return tablaDe(["Table", "Create Table"], [[t7.n, createTexto(t7)]]); }
      if (cur.si("COLUMNS") || cur.si("FIELDS")) { if (!cur.si("FROM")) cur.pide("IN"); return self.una("DESCRIBE " + bq(cur.nombre())); }
      if (cur.si("INDEX") || cur.si("INDEXES") || cur.si("KEYS")) {
        if (!cur.si("FROM")) cur.pide("IN"); var b8 = self.usa(), t8 = self.pideTabla(b8, cur.nombre()), f8 = [];
        if (t8.pk.length) f8.push(["PRIMARY", "sí", t8.pk.join(", ")]);
        t8.uniques.forEach(function (x) { f8.push([x.n, "sí", x.cols.join(", ")]); });
        t8.indices.forEach(function (x) { f8.push([x.n, "no", x.cols.join(", ")]); });
        t8.fks.forEach(function (x) { f8.push([x.n, "no", x.cols.join(", ")]); });
        return tablaDe(["Key_name", "Único", "Columnas"], f8);
      }
      if (cur.si("GRANTS")) {
        var quien = cur.si("FOR") ? cuenta(cur) : { u: "root", h: "localhost" }, us = self.usuario(quien);
        if (!us) throw ErrorSQL(1141, "No existe ese usuario.");
        var cab = "'" + us.u + "'@'" + us.h + "'";
        return tablaDe(["Grants for " + us.u + "@" + us.h], (us.grants.length ? us.grants : [{ priv: "USAGE", obj: "*.*" }]).map(function (g) { return ["GRANT " + g.priv + " ON " + g.obj + " TO " + cab + (g.opt ? " WITH GRANT OPTION" : "")]; }));
      }
      cur.mal("SHOW DATABASES, TABLES, CREATE TABLE, COLUMNS, INDEX o GRANTS");
    }
    if (cur.si("DESCRIBE") || cur.si("DESC") || (cur.es("EXPLAIN") && !cur.es("EXPLAIN", "SELECT") && cur.si("EXPLAIN"))) {
      var n9 = cur.nombreBD(), t9 = self.pideTabla(self.usa(n9.bd), n9.n);
      return tablaDe(["Field", "Type", "Null", "Key", "Default", "Extra"], t9.cols.map(function (c) {
        var key = t9.pk.indexOf(c.n) >= 0 ? "PRI" : t9.uniques.some(function (u) { return u.cols[0] === c.n && u.cols.length === 1; }) ? "UNI" : claves(t9).some(function (u) { return u.cols[0] === c.n; }) || t9.fks.some(function (f) { return f.cols[0] === c.n; }) ? "MUL" : "";
        var df = !c.def || c.def.k === "null" ? null : c.def.k === "now" ? "CURRENT_TIMESTAMP" : c.def.k === "hoy" ? "CURRENT_DATE" : c.def.v;
        return [c.n, tipoTexto(c), c.notNull ? "NO" : "YES", key, df, c.auto ? "auto_increment" : ""];
      }));
    }
    if (cur.si("GRANT")) {
      var p = privilegios(cur, "TO"); var ug = self.usuario(p.quien);
      if (!ug) throw ErrorSQL(1410, "Ese usuario no existe: créalo antes con CREATE USER.");
      if (p.bd && !self.bd(p.bd)) avisos.push("La base de datos «" + p.bd + "» no existe todavía.");
      var g = ug.grants.filter(function (x) { return x.obj === p.obj; })[0];
      if (!g) ug.grants.push({ priv: p.priv, obj: p.obj, opt: p.opt });
      else { if (g.priv !== "ALL PRIVILEGES") g.priv = p.priv === "ALL PRIVILEGES" ? p.priv : Array.from(new Set(g.priv.split(", ").concat(p.priv.split(", ")))).join(", "); g.opt = g.opt || p.opt; }
      return ok("Privilegios concedidos a " + ug.u + "@" + ug.h + ".");
    }
    if (cur.si("REVOKE")) {
      var p2 = privilegios(cur, "FROM"), ur = self.usuario(p2.quien);
      var g2 = ur && ur.grants.filter(function (x) { return x.obj === p2.obj; })[0];
      if (!g2) throw ErrorSQL(1141, "Ese usuario no tiene privilegios concedidos sobre " + p2.obj + ".");
      if (p2.priv !== "ALL PRIVILEGES" && g2.priv === "ALL PRIVILEGES") throw ErrorSQL(1235, "Este IDE no reparte ALL PRIVILEGES: haz REVOKE ALL PRIVILEGES y concede solo los que quieras.");
      var quedan = p2.priv === "ALL PRIVILEGES" ? [] : g2.priv.split(", ").filter(function (x) { return p2.priv.split(", ").indexOf(x) < 0; });
      if (quedan.length) g2.priv = quedan.join(", "); else ur.grants.splice(ur.grants.indexOf(g2), 1);
      return ok("Privilegios retirados.");
    }
    if (cur.si("FLUSH", "PRIVILEGES")) return ok("Privilegios recargados.");
    if (verbo === "SELECT" && /\bmysql\s*\.\s*user\b/i.test(sql)) return tablaDe(["User", "Host"], self.usuarios.map(function (x) { return [x.u, x.h]; }));
    if (verbo === "SELECT" && cur.es("SELECT", "DATABASE", "(", ")")) return tablaDe(["DATABASE()"], [[self.actual]]);
    if (/^(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)$/.test(verbo)) {
      if (verbo === "SELECT" && !self.actual) { var tmp = self.sqlite(); var viejo = self.usa; self.usa = function () { return { sq: tmp }; }; try { return self.dml(cur, verbo); } finally { self.usa = viejo; tmp.close(); } }
      return self.dml(cur, verbo);
    }
    cur.mal("sentencia no reconocida");
  })();
  r.avisos = avisos;
  return r;
};
function cuenta(cur) {
  var t = cur.ver(); if (!t || (t.t !== "str" && t.t !== "id" && t.t !== "bq")) cur.mal("falta el usuario: 'nombre'@'localhost'");
  cur.i++; var h = "%";
  if (cur.si("@")) { var t2 = cur.ver(); if (!t2) cur.mal("falta el host"); h = t2.v; cur.i++; }
  return { u: t.v, h: h };
}
function privilegios(cur, hacia) {
  var lista = [], obj, bd = null;
  do {
    var p = [];
    while (!cur.fin() && !cur.es(",") && !cur.es("ON")) p.push(cur.nombre().toUpperCase());
    var s = p.join(" ");
    if (s === "ALL") s = "ALL PRIVILEGES";
    if (!/^(ALL PRIVILEGES|SELECT|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|INDEX|REFERENCES|EXECUTE|TRIGGER|USAGE|CREATE VIEW|SHOW VIEW|CREATE USER|GRANT OPTION)$/.test(s)) cur.mal("privilegio no válido «" + s + "»");
    lista.push(s);
  } while (cur.si(","));
  cur.pide("ON");
  var a = cur.si("*") ? "*" : cur.nombre();
  if (cur.si(".")) { var b = cur.si("*") ? "*" : cur.nombre(); obj = a + "." + b; } else obj = a + ".*";
  if (a !== "*") bd = a;
  cur.pide(hacia);
  var quien = cuenta(cur), opt = false;
  if (cur.si("WITH", "GRANT")) { if (cur.es("OPTIONS")) cur.mal("es WITH GRANT OPTION, en singular"); cur.pide("OPTION"); opt = true; }
  cur.acabado();
  return { priv: lista.join(", "), obj: obj, bd: bd, quien: quien, opt: opt };
}
Motor.prototype.usuario = function (c) { return this.usuarios.filter(function (x) { return x.u === c.u && (x.h === c.h || c.h === "%"); })[0] || null; };

/* Ejecuta un script y se detiene en el primer error, como Workbench. */
Motor.prototype.ejecuta = function (script) {
  var res = [], l = sentencias(script);
  for (var i = 0; i < l.length; i++) {
    var s = l[i], r;
    try { if (s.error) throw s.error; r = this.una(s.sql); }
    catch (e) { res.push({ tipo: "error", sql: s.sql, a: s.a, mensaje: e.mysql ? e.message : "ERROR: " + e.message }); break; }
    if (r) { r.sql = s.sql; res.push(r); }
  }
  return res;
};
Motor.prototype.exporta = function (nombre) {
  var b = this.usa(nombre), out = "-- Exportado desde el IDE de MySQL\nCREATE DATABASE IF NOT EXISTS " + bq(b.n) + ";\nUSE " + bq(b.n) + ";\nSET FOREIGN_KEY_CHECKS = 0;\n\n";
  var hechas = {}, orden = [];
  var visita = function (k) { if (hechas[k] || !b.tablas[k]) return; hechas[k] = 1; b.tablas[k].fks.forEach(function (f) { visita(f.ref); }); orden.push(k); };
  Object.keys(b.tablas).forEach(visita);
  var self = this;
  orden.forEach(function (k) {
    out += createTexto(b.tablas[k]) + ";\n";
    var d = self.filas(b, k);
    if (d.v.length) out += "INSERT INTO " + bq(k) + " (" + d.c.map(bq).join(", ") + ") VALUES\n" + d.v.map(function (f) { return "  (" + f.map(lit).join(", ") + ")"; }).join(",\n") + ";\n";
    out += "\n";
  });
  return out + "SET FOREIGN_KEY_CHECKS = 1;\n";
};
Motor.prototype.guarda = function () {
  var o = { v: 1, actual: this.actual, fk: this.fk, usuarios: this.usuarios, bds: {} };
  for (var k in this.bds) { var b = this.bds[k]; o.bds[k] = { tablas: b.tablas, datos: this.datos(b), seq: secuencias(b.sq) }; }
  return JSON.stringify(o, function (key, v) { return v instanceof Uint8Array ? { $bin: Array.from(v) } : v; });
};
Motor.prototype.carga = function (texto) {
  var o = JSON.parse(texto, function (key, v) { return v && v.$bin ? new Uint8Array(v.$bin) : v; });
  this.reinicia(); this.usuarios = o.usuarios; this.fk = o.fk !== false;
  for (var k in o.bds) {
    var b = { n: k, sq: this.sqlite(), tablas: {} }, g = o.bds[k];
    this.bds[k] = b;
    this.reconstruye(b, g.tablas, g.datos, false);
    for (var t in g.seq) if (g.tablas[t]) ponSecuencia(b.sq, t, g.seq[t]);
  }
  this.actual = o.actual;
};

raiz.MotorSQL = { Motor: Motor, sentencias: sentencias, lex: lex, createTexto: createTexto, tipoTexto: tipoTexto };
if (typeof module !== "undefined" && module.exports) module.exports = raiz.MotorSQL;
})(typeof window !== "undefined" ? window : globalThis);
