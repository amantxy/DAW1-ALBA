/* Apartado privado del examen. El contenido no está en el repositorio: se lee de Supabase
   (tabla contenido_privado, que solo deja leer a su propietaria). */
(function(){
"use strict";
var zona=document.getElementById("zona"),hecho=false;
function aviso(t){zona.textContent=t}
async function pinta(A){
 if(hecho)return;hecho=true;
 if(!A.admin){aviso("Este apartado es privado.");return}
 var r=await window.DAW1_SB.from("contenido_privado").select("html").eq("clave","examen-bd-enero").maybeSingle();
 if(r.error||!r.data||typeof DOMPurify==="undefined"){hecho=false;aviso("No se pudo cargar. Comprueba la conexión y recarga.");return}
 zona.innerHTML=DOMPurify.sanitize(r.data.html)}
if(window.DAW1_ACC&&window.DAW1_ACC.listo)pinta(window.DAW1_ACC);else document.addEventListener("daw1-acceso",function(e){pinta(e.detail)});
})();
