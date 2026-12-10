/* Interfaz del IDE de MySQL. Guarda el script y las bases de datos en este navegador. */
(function () {
"use strict";
var $ = function (s) { return document.querySelector(s); };
var ed = $("#sql"), motor = null, elegida = null, CLAVE = "bd:sql:";
function lee(k) { try { return localStorage.getItem(CLAVE + k); } catch (e) { return null; } }
function pon(k, v) { try { localStorage.setItem(CLAVE + k, v); } catch (e) {} }
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function estado(t) { $("#estado").textContent = t || ""; }
function numeros() { var n = ed.value.split("\n").length, s = ""; for (var i = 1; i <= n; i++) s += i + "\n"; $("#nums").textContent = s; $("#nums").scrollTop = ed.scrollTop; }
function ponTexto(t) { ed.value = t; numeros(); pon("script", t); }
function bq(n) { return "`" + n.replace(/`/g, "``") + "`"; }
function tablaHTML(cols, filas) {
  return '<table class="d"><tr>' + cols.map(function (c) { return "<th>" + esc(c) + "</th>"; }).join("") + "</tr>" +
    filas.map(function (f) { return "<tr>" + f.map(function (v) { return v === null ? '<td class="nulo">NULL</td>' : "<td>" + esc(v instanceof Uint8Array ? "BLOB (" + v.length + " bytes)" : v) + "</td>"; }).join("") + "</tr>"; }).join("") + "</table>";
}
function vista(v) {
  document.querySelectorAll(".tabs button").forEach(function (b) { b.setAttribute("aria-selected", String(b.dataset.v === v)); });
  document.querySelectorAll(".vista").forEach(function (s) { s.hidden = s.id !== v; });
  if (v === "dia") diagrama();
}

/* ---------- Ejecutar ---------- */
function ejecuta(texto, desde) {
  if (!motor) return;
  var r = motor.ejecuta(texto), o = "";
  r.forEach(function (x) {
    o += '<div class="res' + (x.tipo === "error" ? " mal" : "") + '"><code title="' + esc(x.sql) + '">' + esc(x.sql.replace(/\s+/g, " ").slice(0, 160)) + '</code><div class="m">' + esc(x.mensaje) + "</div>" +
      (x.avisos || []).map(function (a) { return '<div class="av">Aviso: ' + esc(a) + "</div>"; }).join("") +
      (x.tipo === "filas" && x.columnas.length ? tablaHTML(x.columnas, x.filas) : "") + "</div>";
  });
  var mal = r.filter(function (x) { return x.tipo === "error"; })[0];
  if (mal && mal.a !== undefined) {
    var pos = (desde || 0) + mal.a, linea = ed.value.slice(0, pos).split("\n").length;
    o = '<div class="res mal"><div class="m">Se ha parado en la línea ' + linea + ". Lo anterior sí se ha ejecutado.</div></div>" + o;
  }
  $("#res").innerHTML = o || "No hay ninguna sentencia que ejecutar.";
  estado(r.length + (r.length === 1 ? " sentencia" : " sentencias") + (mal ? " · hay un error" : " · sin errores"));
  vista("res"); arbol(); if (elegida) verTabla(elegida.bd, elegida.t, true);
  pon("estado", motor.guarda());
}
function todo() {
  var a = ed.selectionStart, b = ed.selectionEnd;
  if (b > a && ed.value.slice(a, b).trim()) ejecuta(ed.value.slice(a, b), a); else ejecuta(ed.value, 0);
}
function una() {
  var p = ed.selectionStart, l = MotorSQL.sentencias(ed.value), s = null;
  for (var i = 0; i < l.length; i++) { s = l[i]; if (p <= l[i].b + 1) break; }
  if (s) ejecuta(ed.value.slice(s.a, s.b), s.a);
}

/* ---------- Árbol de bases de datos ---------- */
function arbol() {
  var abiertos = {};
  document.querySelectorAll("#arbol details[open]").forEach(function (d) { abiertos[d.dataset.k] = 1; });
  var nombres = Object.keys(motor.bds), o = "<h2>Bases de datos</h2>";
  if (!nombres.length) o += "<p>Todavía no hay ninguna. Prueba con <code>CREATE DATABASE colegio;</code></p>";
  nombres.forEach(function (n) {
    var b = motor.bds[n], act = motor.actual === n;
    o += '<details data-k="' + esc(n) + '"' + (act || abiertos[n] ? " open" : "") + (act ? ' class="activa"' : "") + "><summary><b>" + esc(n) + "</b>" + (act ? " (en uso)" : "") + "</summary>";
    Object.keys(b.tablas).sort().forEach(function (t) {
      var d = b.tablas[t], k = n + "." + t;
      o += '<details data-k="' + esc(k) + '"' + (abiertos[k] ? " open" : "") + "><summary>" + esc(t) + '</summary><button class="ver" data-bd="' + esc(n) + '" data-t="' + esc(t) + '">Ver datos</button><ul>' +
        d.cols.map(function (c) {
          var m = d.pk.indexOf(c.n) >= 0 ? "PK " : d.fks.some(function (f) { return f.cols.indexOf(c.n) >= 0; }) ? "FK " : "";
          return "<li>" + (m ? "<b>" + m + "</b>" : "") + esc(c.n) + " <small>" + esc(MotorSQL.tipoTexto(c)) + "</small></li>";
        }).join("") + "</ul></details>";
    });
    if (!Object.keys(b.tablas).length) o += "<ul><li><small>sin tablas</small></li></ul>";
    o += "</details>";
  });
  $("#arbol").innerHTML = o;
}
function verTabla(bd, t, callado) {
  var b = motor.bd(bd), d = b && b.tablas[t];
  if (!d) { elegida = null; $("#tab").textContent = "Elige una tabla en la lista de la izquierda."; return; }
  elegida = { bd: bd, t: t };
  var f = motor.filas(b, t);
  var previo = motor.actual; motor.actual = b.n;
  var est = motor.ejecuta("DESCRIBE " + bq(t) + ";")[0], cr = motor.ejecuta("SHOW CREATE TABLE " + bq(t) + ";")[0];
  motor.actual = previo;
  $("#tab").innerHTML = "<h3>" + esc(bd) + "." + esc(t) + "</h3>" + (f.v.length ? tablaHTML(f.c, f.v) : "<p>La tabla está vacía.</p>") +
    "<h3>Estructura</h3>" + tablaHTML(est.columnas, est.filas) + '<h3>Sentencia CREATE</h3><pre class="code">' + esc(cr.filas[0][1]) + "</pre>";
  if (!callado) vista("tab");
}

/* ---------- Diagrama de tablas ---------- */
function diagrama() {
  var b = motor && motor.actual && motor.bd(motor.actual), caja = $("#dia");
  if (!b || !Object.keys(b.tablas).length) { caja.textContent = "Usa una base de datos con tablas (USE nombre;) para ver su diagrama."; return; }
  var nivel = {}, hondo = function (t, vistos) {
    if (nivel[t] !== undefined) return nivel[t];
    if (vistos[t]) return 0;
    vistos[t] = 1;
    return (nivel[t] = b.tablas[t].fks.reduce(function (m, f) { return f.ref !== t && b.tablas[f.ref] ? Math.max(m, hondo(f.ref, vistos) + 1) : m; }, 0));
  };
  var cols = [], pos = {}, W = 240, H = 20, o = "", lineas = "", maxY = 0;
  Object.keys(b.tablas).sort().forEach(function (t) { var n = hondo(t, {}); (cols[n] = cols[n] || []).push(t); });
  cols = cols.filter(Boolean);
  cols.forEach(function (l, i) {
    var y = 10;
    l.forEach(function (t) { var d = b.tablas[t], alto = H * (d.cols.length + 1) + 8; pos[t] = { x: 10 + i * (W + 70), y: y, h: alto }; y += alto + 24; maxY = Math.max(maxY, y); });
  });
  Object.keys(pos).forEach(function (t) {
    var d = b.tablas[t], p = pos[t];
    o += '<rect x="' + p.x + '" y="' + p.y + '" width="' + W + '" height="' + p.h + '" rx="6" style="fill:var(--hoja);stroke:var(--c);stroke-width:1.5"/><rect x="' + p.x + '" y="' + p.y + '" width="' + W + '" height="' + H + '" rx="6" style="fill:var(--cs)"/>' +
      '<text x="' + (p.x + 8) + '" y="' + (p.y + 14) + '" font-size="13" font-weight="700" style="fill:var(--tinta)">' + esc(t) + "</text>";
    d.cols.forEach(function (c, i) {
      var m = d.pk.indexOf(c.n) >= 0 ? "PK" : d.fks.some(function (f) { return f.cols.indexOf(c.n) >= 0; }) ? "FK" : "";
      var y = p.y + H * (i + 1) + 15;
      o += '<text x="' + (p.x + 8) + '" y="' + y + '" font-size="10" font-weight="700" style="fill:var(--c)">' + m + '</text><text x="' + (p.x + 30) + '" y="' + y + '" font-size="11" style="fill:var(--tinta)">' + esc((c.n + " " + c.tipo.toLowerCase()).slice(0, 31)) + "</text>";
    });
    d.fks.forEach(function (f) {
      var r = pos[f.ref]; if (!r) return;
      var y1 = p.y + H * (d.cols.findIndex(function (c) { return c.n === f.cols[0]; }) + 1) + 11;
      var y2 = r.y + H * (b.tablas[f.ref].cols.findIndex(function (c) { return c.n === f.refCols[0]; }) + 1) + 11;
      var izq = r.x < p.x, x1 = izq ? p.x : p.x + W, x2 = izq ? r.x + W : r.x + W, dx = izq ? -45 : 45;
      lineas += '<path d="M' + x1 + " " + y1 + " C" + (x1 + dx) + " " + y1 + " " + (x2 + 45) + " " + y2 + " " + x2 + " " + y2 + '" style="fill:none;stroke:var(--suave);stroke-width:1.5"/><circle cx="' + x2 + '" cy="' + y2 + '" r="4" style="fill:var(--c)"/>';
    });
  });
  var ancho = cols.length * (W + 70) + 20;
  caja.innerHTML = '<p>Base de datos <b>' + esc(b.n) + '</b>. El punto marca la columna referenciada.</p><svg width="' + ancho + '" height="' + (maxY + 10) + '" role="img" aria-label="Diagrama de las tablas y sus claves ajenas">' + o + lineas + "</svg>";
}

/* ---------- Asistente de tabla nueva ---------- */
var TIPOS = ["INT", "INT UNSIGNED", "VARCHAR(50)", "VARCHAR(255)", "CHAR(9)", "TEXT", "DECIMAL(8,2)", "DATE", "DATETIME", "TIMESTAMP", "BOOLEAN", "ENUM('a','b')", "BLOB"];
function filaCol(nombre, tipo, pk) {
  var d = document.createElement("div");
  d.className = "fila";
  d.innerHTML = '<input type="text" class="n" placeholder="columna" aria-label="Nombre de la columna" value="' + (nombre || "") + '"><input type="text" class="t" list="tipos" aria-label="Tipo" value="' + (tipo || "VARCHAR(50)") + '">' +
    ["PK", "NOT NULL", "UNIQUE", "AUTO_INCREMENT"].map(function (x) { return '<label><input type="checkbox" data-o="' + x + '"' + (pk && (x === "PK" || x === "AUTO_INCREMENT") ? " checked" : "") + ">" + x + "</label>"; }).join("") +
    '<label>Referencia <input type="text" class="r" placeholder="tabla(columna)"></label><button type="button" aria-label="Quitar columna">✕</button>';
  d.querySelector("button").onclick = function () { d.remove(); };
  $("#ntCols").appendChild(d);
}
function creaTabla() {
  var nombre = $("#ntNom").value.trim(), l = [], pk = [], fk = [];
  document.querySelectorAll("#ntCols .fila").forEach(function (f) {
    var n = f.querySelector(".n").value.trim(); if (!n) return;
    var s = "  " + n + " " + f.querySelector(".t").value.trim();
    var m = {}; f.querySelectorAll("[data-o]").forEach(function (c) { m[c.dataset.o] = c.checked; });
    if (m["NOT NULL"]) s += " NOT NULL";
    if (m.AUTO_INCREMENT) s += " AUTO_INCREMENT";
    if (m.UNIQUE) s += " UNIQUE";
    if (m.PK) pk.push(n);
    l.push(s);
    var r = /^\s*(\w+)\s*\(\s*(\w+)\s*\)\s*$/.exec(f.querySelector(".r").value);
    if (r) fk.push("  FOREIGN KEY (" + n + ") REFERENCES " + r[1] + " (" + r[2] + ")");
  });
  if (!nombre || !l.length) { estado("Pon el nombre de la tabla y al menos una columna."); return; }
  if (pk.length) l.push("  PRIMARY KEY (" + pk.join(", ") + ")");
  var sql = "CREATE TABLE " + nombre + " (\n" + l.concat(fk).join(",\n") + "\n);\n";
  ponTexto((ed.value.trim() ? ed.value.replace(/\s*$/, "") + "\n\n" : "") + sql);
  ed.focus(); ed.selectionStart = ed.value.length - sql.length; ed.selectionEnd = ed.value.length;
  estado("CREATE TABLE añadido al final del editor y seleccionado: pulsa Ejecutar.");
}

/* ---------- Archivos y botones ---------- */
function baja(texto, nombre) {
  var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([texto], { type: "application/sql" })); a.download = nombre;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
}
$("#bRun").onclick = todo;
$("#bUna").onclick = una;
$("#bGuardar").onclick = function () { baja(ed.value, "script.sql"); };
$("#bExportar").onclick = function () { try { var n = motor.usa().n; baja(motor.exporta(n), n + ".sql"); } catch (e) { estado(e.message); } };
$("#bAbrir").onclick = function () { $("#arch").click(); };
$("#arch").onchange = function (e) { var f = e.target.files[0]; e.target.value = ""; if (!f) return; var r = new FileReader(); r.onload = function () { ponTexto(r.result); }; r.readAsText(f); };
$("#bReset").onclick = function () {
  if (!motor || !confirm("Se borran todas las bases de datos de este IDE (el texto del editor se queda). ¿Seguro?")) return;
  motor.reinicia(); elegida = null; pon("estado", motor.guarda()); arbol(); verTabla(); $("#res").textContent = "Todo borrado."; estado("");
};
SQL_EJEMPLOS.forEach(function (x) { var o = document.createElement("option"); o.value = x.id; o.textContent = x.t; $("#ejemplos").appendChild(o); });
function ejemplo(id) {
  var x = SQL_EJEMPLOS.filter(function (e) { return e.id === id; })[0]; if (!x) return;
  if (ed.value.trim() && !SQL_EJEMPLOS.some(function (e) { return e.sql === ed.value; }) && !confirm("Se sustituye lo que hay en el editor. ¿Seguir?")) return;
  ponTexto(x.sql);
}
$("#ejemplos").onchange = function (e) { ejemplo(e.target.value); e.target.value = ""; };
$("#arbol").onclick = function (e) { var b = e.target.closest(".ver"); if (b) verTabla(b.dataset.bd, b.dataset.t); };
document.querySelectorAll(".tabs button").forEach(function (b) { b.onclick = function () { vista(b.dataset.v); }; });
ed.addEventListener("input", function () { numeros(); pon("script", ed.value); });
ed.addEventListener("scroll", function () { $("#nums").scrollTop = ed.scrollTop; });
ed.addEventListener("keydown", function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); e.shiftKey ? una() : todo(); }
  else if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); ed.setRangeText("  ", ed.selectionStart, ed.selectionEnd, "end"); numeros(); }
});
var dl = document.createElement("datalist"); dl.id = "tipos"; TIPOS.forEach(function (t) { var o = document.createElement("option"); o.value = t; dl.appendChild(o); }); document.body.appendChild(dl);
$("#ntMas").onclick = function () { filaCol(); };
$("#ntCrear").onclick = creaTabla;
filaCol("id", "INT UNSIGNED", true); filaCol("nombre", "VARCHAR(50)");

ponTexto(lee("script") || SQL_EJEMPLOS[0].sql);
var pedido = new URLSearchParams(location.search).get("ej");
if (pedido) ejemplo(pedido);
if (!window.initSqlJs) { estado("No se ha podido cargar el motor. Revisa la conexión y recarga la página."); return; }
initSqlJs({ locateFile: function (f) { return "https://cdn.jsdelivr.net/npm/sql.js@1.13.0/dist/" + f; } }).then(function (SQL) {
  motor = new MotorSQL.Motor(SQL);
  var g = lee("estado");
  if (g) { try { motor.carga(g); } catch (e) { motor.reinicia(); } }
  arbol(); estado("Listo. Ctrl+Intro ejecuta el script.");
}).catch(function () { estado("No se ha podido cargar el motor. Revisa la conexión y recarga la página."); });
})();
