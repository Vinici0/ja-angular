// Auditoría de un archivo REAL descargado contra la respuesta de la API.
// Uso: node scripts/check-payments-export.cjs reporte.xlsx respuesta.json [formaPago]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Excel = require('exceljs');
const [archivo, fuente, forma] = process.argv.slice(2);
const datos = JSON.parse(fs.readFileSync(fuente, 'utf8'));
const meses = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
const numero = (p) => `${p.SerieFactura?.trim() ? p.SerieFactura.trim() + '-' : ''}${String(p.Numero || '').trim().padStart(10, '0')}`;
const n = (v) => Number(v) || 0;
const red = (v) => Math.round(v * 100) / 100;
let celdas = 0;
let fechas = 0;
const valor = (c) => c.formula ? c.result : c.value;
function comparar(actual, esperado, contexto) {
  celdas++;
  if (typeof esperado === 'number') assert.ok(typeof actual === 'number' && Math.abs(actual - esperado) < 0.005, `${contexto}: ${actual} != ${esperado}`);
  else assert.equal(actual == null ? '' : actual, esperado == null ? '' : esperado, contexto);
}
function compararFecha(actual, esperado, contexto) {
  fechas++;
  if (!esperado) return comparar(actual, '', contexto);
  assert.ok(actual instanceof Date, contexto + ': no es fecha');
  comparar(actual.toISOString().slice(0, 10), esperado.slice(0, 10), contexto);
}

(async () => {
  const libro = new Excel.Workbook();
  await libro.xlsx.readFile(archivo);
  assert.deepEqual(libro.worksheets.map((h) => h.name), ['Resumen','Pagos','Multas cobradas','Anuladas','Detalle conceptos','Meses cancelados','Comprobación']);
  const coincidentes = datos.facturas.filter((p) => !forma || p.FormaPago?.trim() === forma);
  const pagadas = coincidentes.filter((p) => !p.Anulada);
  const anuladas = coincidentes.filter((p) => p.Anulada);
  const multas = forma ? [] : datos.multas;
  const ids = new Set(pagadas.map((p) => p.idCompra));
  const porNumero = new Map(pagadas.map((p) => [numero(p), p]));
  assert.equal(porNumero.size, pagadas.length, 'Números de factura duplicados');
  const detalles = datos.detalle.filter((d) => ids.has(d.idCompra));
  const porId = new Map(datos.facturas.map((p) => [p.idCompra, p]));
  const mesesF = datos.meses.filter((m) => ids.has(m.idCompra));
  const hoja = (nombre, cantidad) => {
    const h = libro.getWorksheet(nombre);
    assert.equal(h.rowCount, cantidad + 5, nombre + ': filas omitidas o adicionales');
    assert.ok(!cantidad || h.autoFilter, nombre + ': sin filtro');
    assert.equal(h.getCell('A3').value.includes(forma || 'Filtros:'), true, nombre + ': filtros');
    return h;
  };
  const p = hoja('Pagos', pagadas.length);
  const vistos = new Set();
  const sumCat = (f, cat) => red(detalles.filter((d) => d.idCompra === f.idCompra && d.Categoria === cat).reduce((s, d) => s + n(d.Subtotal), 0));
  for (let r = 5; r < p.rowCount; r++) {
    const f = porNumero.get(valor(p.getCell(r, 3)));
    assert.ok(f, `Pagos fila ${r}: factura inesperada`);
    assert.ok(!vistos.has(f.idCompra), 'Factura repetida'); vistos.add(f.idCompra);
    const esperado = [r-4, null, numero(f), f.Nombre?.trim(), n(f.Total), f.FormaPago?.trim(), f.Usuario?.trim(), null,
      f.Manzana, f.Lote, f.Medidor, sumCat(f,'Agua básico'), sumCat(f,'Agua excedente'), sumCat(f,'Alcantarillado'),
      red(sumCat(f,'Otros servicios')+sumCat(f,'Multas')), n(f.Descuento), n(f.Iva), n(f.SubtotalCero), n(f.SubtotalIva),
      f.Ruc || '', f.AutFactura || '', f.Email || '', f.Celular || '', f.Estacion || '', (f.FechaEditado || '').substring(11,16),
      mesesF.filter((m) => m.idCompra === f.idCompra).length, 'Pagada'];
    esperado.forEach((v, i) => { if (i !== 1 && i !== 7) comparar(valor(p.getCell(r,i+1)), v, `Pagos!${r},${i+1}`); });
    compararFecha(valor(p.getCell(r,2)), f.Fecha, `Pagos!B${r}`);
    assert.ok(!String(valor(p.getCell(r,8))).includes('undefined'), 'Periodo inválido');
  }
  const det = hoja('Detalle conceptos', detalles.length);
  detalles.forEach((d, i) => {
    const f = porId.get(d.idCompra), r = i+5;
    compararFecha(valor(det.getCell(r,1)), f.Fecha, `Detalle!A${r}`);
    [numero(f), f.Nombre?.trim(), f.Medidor || '', f.Manzana || '', f.Lote || '', d.Categoria, d.CodigoArticulo || '', d.Articulo || '', d.Notas || '', n(d.Cantidad), n(d.Precio), n(d.Subtotal), 'Pagada']
      .forEach((v, c) => comparar(valor(det.getCell(r,c+2)),v,`Detalle!${r},${c+2}`));
  });
  const mes = hoja('Meses cancelados', mesesF.length);
  mesesF.forEach((m,i) => {
    const f=porId.get(m.idCompra),r=i+5;
    compararFecha(valor(mes.getCell(r,1)),f.Fecha,`Meses!A${r}`);
    [numero(f),f.Nombre?.trim(),f.Medidor || '',f.Manzana || '',f.Lote || '',m.Anio ?? '',m.Mes ? meses[m.Mes-1] : '',m.LecturaAnterior ?? '',m.LecturaActual ?? '',n(m.Consumo),n(m.Basico),n(m.Excedente),n(m.Alcantarillado),n(m.TotalPlanilla),n(m.ValorPagado),n(m.SaldoActual),'Pagada']
      .forEach((v,c)=>comparar(valor(mes.getCell(r,c+2)),v,`Meses!${r},${c+2}`));
  });
  const mul = hoja('Multas cobradas',multas.length);
  multas.forEach((m,i)=>{
    const r=i+5;
    compararFecha(valor(mul.getCell(r,2)),m.FechaPago,`Multas!B${r}`);
    compararFecha(valor(mul.getCell(r,8)),m.FechaMulta,`Multas!H${r}`);
    const valores=[i+1,null,m.Nombre?.trim(),m.Ruc || '',m.Manzana || '',m.Lote || '',m.TipoMulta || '',null,m.Descripcion || '',n(m.Valor)];
    valores.forEach((v,c)=>{if(c!==1 && c!==7) comparar(valor(mul.getCell(r,c+1)),v,`Multas!${r},${c+1}`);});
  });
  const anu = hoja('Anuladas',anuladas.length);
  anuladas.forEach((f,i)=>{
    const r=i+5;
    compararFecha(valor(anu.getCell(r,1)),f.Fecha,`Anuladas!A${r}`);
    [numero(f),f.Nombre?.trim(),f.Ruc || '',f.Medidor || '',f.Manzana || '',f.Lote || '',n(f.Total),f.Usuario?.trim(),f.FechaEditado || '',f.FormaPago?.trim()]
      .forEach((v,c)=>comparar(valor(anu.getCell(r,c+2)),v,`Anuladas!${r},${c+2}`));
  });
  const control = hoja('Comprobación',pagadas.length);
  for(let r=5;r<control.rowCount;r++) {
    const f=porNumero.get(valor(control.getCell(r,1)));
    assert.ok(f, 'Control sin factura');
    const conceptos=red(detalles.filter((d)=>d.idCompra===f.idCompra).reduce((s,d)=>s+n(d.Subtotal),0));
    const calculado=red(conceptos-n(f.Descuento)+n(f.Iva)),dif=red(calculado-n(f.Total));
    [numero(f),f.Nombre?.trim(),conceptos,n(f.Descuento),n(f.Iva),calculado,n(f.Total),dif,dif===0?'Cuadra':'Revisar']
      .forEach((v,c)=>comparar(valor(control.getCell(r,c+1)),v,`Control!${r},${c+1}`));
  }
  const total=red(pagadas.reduce((s,f)=>s+n(f.Total),0));
  const totalMultas=red(multas.reduce((s,m)=>s+n(m.Valor),0));
  const res=libro.getWorksheet('Resumen');
  for(const [celda,v] of [['B7',total],['B8',totalMultas],['B9',red(total+totalMultas)],['B23',pagadas.length],['B24',anuladas.length],['B25',multas.length]]) comparar(valor(res.getCell(celda)),v,`Resumen!${celda}`);
  const claves = {
    'Por día': (f)=>f.Fecha.slice(0,10).split('-').reverse().join('/'),
    'Por mes de cobro': (f)=>`${f.Fecha.slice(0,7)} ${meses[+f.Fecha.slice(5,7)-1]}`,
    'Por forma de pago': (f)=>f.FormaPago?.trim() || '(sin dato)',
    'Por usuario (cajero)': (f)=>f.Usuario?.trim() || '(sin dato)',
  };
  let agrupar;
  for(let r=37;r<=res.rowCount;r++) {
    const clave=valor(res.getCell(r,1));
    if(claves[clave]) {agrupar=claves[clave];continue;}
    if(!clave)continue;
    assert.ok(agrupar,'Sección de resumen desconocida');
    const grupo=clave==='TOTAL'?pagadas:pagadas.filter(f=>agrupar(f)===clave);
    assert.ok(grupo.length || clave==='TOTAL','Grupo sin fuente: '+clave);
    const suma=(fn)=>red(grupo.reduce((s,f)=>s+fn(f),0));
    [grupo.length,suma(f=>sumCat(f,'Agua básico')),suma(f=>sumCat(f,'Agua excedente')),suma(f=>sumCat(f,'Alcantarillado')),
      suma(f=>sumCat(f,'Otros servicios')+sumCat(f,'Multas')),suma(f=>n(f.Descuento)),suma(f=>n(f.Total))]
      .forEach((v,c)=>comparar(valor(res.getCell(r,c+2)),v,`Resumen agrupado!${r},${c+2}`));
  }

  // Verificar fórmulas usando las celdas precedentes y no sus resultados en memoria de Angular.
  function referencia(ref, actual) {
    const m=ref.match(/^(?:'([^']+)'!|([^!]+)!)?([A-Z]+\d+)$/);
    assert.ok(m, 'Referencia no reconocida: '+ref);
    return valor(libro.getWorksheet(m[1]||m[2]||actual).getCell(m[3])) ?? 0;
  }
  function rango(ref, actual) {
    const m=ref.match(/^(?:'([^']+)'!|([^!]+)!)?([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
    assert.ok(m && m[3]===m[5], 'Rango no reconocido: '+ref);
    const h=libro.getWorksheet(m[1]||m[2]||actual);
    return Array.from({length:+m[6]-+m[4]+1},(_,i)=>valor(h.getCell(m[3]+(+m[4]+i))) ?? 0);
  }
  let formulas=0;
  for(const h of libro.worksheets) h.eachRow((fila)=>fila.eachCell((c)=>{
    assert.ok(c.type!==Excel.ValueType.Error, `${h.name}!${c.address}: error de Excel`);
    if(typeof valor(c)==='number') assert.ok(Number.isFinite(valor(c)),'Número no finito');
    if(!c.formula)return;
    formulas++;
    const f=c.formula;let m, esperado;
    if((m=f.match(/^SUM\(([^)]+)\)$/))) esperado=rango(m[1],h.name).reduce((s,v)=>s+n(v),0);
    else if((m=f.match(/^SUMIF\(([^,]+),"([^"]+)",([^)]+)\)$/))) {const criterios=rango(m[1],h.name),valores=rango(m[3],h.name);esperado=valores.reduce((s,v,i)=>s+(criterios[i]===m[2]?n(v):0),0);}
    else if((m=f.match(/^SUMIF\(([^,]+),([A-Z]+\d+),([^)]+)\)$/))) {const criterios=rango(m[1],h.name),valores=rango(m[3],h.name),clave=referencia(m[2],h.name);esperado=valores.reduce((s,v,i)=>s+(criterios[i]===clave?n(v):0),0);}
    else if((m=f.match(/^COUNTIF\(([^,]+),"([^"]+)"\)$/))) esperado=rango(m[1],h.name).filter(v=>v===m[2]).length;
    else if((m=f.match(/^IF\(([A-Z]+\d+)=0,"([^"]+)","([^"]+)"\)$/))) esperado=referencia(m[1],h.name)===0?m[2]:m[3];
    else if((m=f.match(/^ROUND\(([^,]+),2\)$/))) esperado=red(aritmetica(m[1],h.name));
    else if(/^[A-Z]+\d+[+-]/.test(f)) esperado=aritmetica(f,h.name);
    else esperado=referencia(f,h.name);
    comparar(c.result,esperado,`${h.name}!${c.address} fórmula ${f}`);
  }));
  function aritmetica(f,h){let total=0;for(const m of f.matchAll(/([+-]?)([A-Z]+\d+)/g))total+=(m[1]==='-'?-1:1)*n(referencia(m[2],h));return total;}
  console.log(JSON.stringify({archivo,forma:forma||'Todas',hojas:libro.worksheets.length,celdasComprobadas:celdas,fechasComprobadas:fechas,formulasComprobadas:formulas,pagadas:pagadas.length,anuladas:anuladas.length,detalles:detalles.length,meses:mesesF.length,multas:multas.length,totalIngresos:red(total+totalMultas),resultado:'Sin diferencias'},null,2));
})().catch((e)=>{console.error(e.message);process.exitCode=1;});
