/// <reference types="node" />
import { Workbook, Worksheet } from 'exceljs';
import * as XLSX from 'xlsx';

const AZUL = 'FF263B72';
const GRIS = 'FFF1F5F9';
const VERDE = 'FFDCFCE7';

/**
 * Por encima de este número de filas no se da estilo celda por celda (fuente,
 * alineación y franjas): duplica la memoria y el tiempo. Encabezado, totales,
 * paneles, anchos y filtros se mantienen en todas las hojas.
 */
const MAX_FILAS_CON_ESTILO = 3000;

/** Presentación del reporte, separada de los cálculos para poder comprobar ambos. */
export async function prepararExcelPagos(datos: XLSX.WorkBook): Promise<Workbook> {
  const libro = new Workbook();
  // ExcelJS necesita fechas como números de serie de Excel con formato de fecha.
  // Con cellDates:true, SheetJS escribe t="d" y ExcelJS interpreta el año del
  // texto ISO como un serial (2024 -> julio de 1905).
  await libro.xlsx.load(XLSX.write(datos, { type: 'array', bookType: 'xlsx', cellDates: false }));
  libro.creator = 'Junta de Agua El Portón';
  libro.calcProperties.fullCalcOnLoad = true;

  for (const hoja of libro.worksheets) {
    const resumen = hoja.name === 'Resumen';
    hoja.properties.defaultRowHeight = 22;
    hoja.views = resumen
      ? [{ state: 'normal', showGridLines: false, zoomScale: 90 }]
      : [{ state: 'frozen', ySplit: 4, xSplit: hoja.name === 'Comprobación' ? 2 : 3,
        showGridLines: false, zoomScale: 90 }];
    if (resumen || hoja.rowCount <= MAX_FILAS_CON_ESTILO) hoja.eachRow((fila, numero) => {
      fila.eachCell((celda) => {
        // Al importar, varias celdas pueden compartir el mismo objeto de estilo.
        // Separarlo evita que destacar un total pinte también otros importes.
        celda.style = { ...celda.style };
        celda.font = { name: 'Calibri', size: 11, color: { argb: 'FF1F2937' } };
        celda.alignment = { vertical: 'middle', horizontal: typeof celda.value === 'number' || celda.formula ? 'right' : 'left' };
      });
      if (!resumen && numero > 4 && numero < hoja.rowCount && numero % 2 === 0) {
        fila.eachCell((celda) => { celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }; });
      }
    });
    hoja.getRow(1).height = 32;
    hoja.getCell('A1').font = { name: 'Calibri', size: 18, bold: true, color: { argb: AZUL } };
    for (const numero of [2, 3]) {
      hoja.getRow(numero).height = numero === 3 ? 32 : 24;
      hoja.getRow(numero).alignment = { vertical: 'middle', wrapText: true };
    }

    if (resumen) {
      for (const numero of [6, 11, 22, 28]) pintarFila(hoja, numero, AZUL, true);
      for (const numero of [9, 19]) pintarFila(hoja, numero, VERDE);
      for (const numero of [16, 20, 26]) pintarFila(hoja, numero, GRIS);
      hoja.getRow(9).height = 32;
      hoja.getCell('B9').font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FF166534' } };
      for (let n = 6; n <= 34; n++) {
        hoja.getRow(n).height = 28;
        hoja.getCell(`C${n}`).alignment = { vertical: 'middle', wrapText: true };
      }
      hoja.eachRow((fila, n) => {
        if (n >= 37 && String(fila.getCell(2).value) === 'N° facturas') pintarFila(hoja, n, AZUL, true);
        else if (n >= 37 && fila.getCell(1).value === 'TOTAL') pintarFila(hoja, n, GRIS);
      });
      hoja.addConditionalFormatting({ ref: 'B20', rules: [{ type: 'expression', formulae: ['B20<>0'], priority: 1,
        style: { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } }, font: { bold: true, color: { argb: 'FF991B1B' } } } }] });
    } else {
      pintarFila(hoja, 4, AZUL, true);
      hoja.getRow(4).height = 40;
      hoja.getRow(4).alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      pintarFila(hoja, hoja.rowCount, hoja.name === 'Anuladas' ? GRIS : VERDE);
      // Los filtros excluyen la fila de totales. Los identificadores siguen siendo texto.
      hoja.columns.forEach((columna) => { columna.width = Math.max(columna.width || 12, 12); });
      if (hoja.name === 'Pagos') {
        hoja.getColumn(3).width = 23;
        hoja.getColumn(4).width = 40;
        hoja.getColumn(8).width = 28;
      }
      if (hoja.name === 'Comprobación' && hoja.rowCount > 5) {
        hoja.addConditionalFormatting({ ref: `H5:I${hoja.rowCount - 1}`, rules: [{ type: 'expression', formulae: ['$H5<>0'], priority: 1,
          style: { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } }, font: { color: { argb: 'FF991B1B' }, bold: true } } }] });
      }
    }
    hoja.pageSetup = { paperSize: 9, orientation: resumen ? 'portrait' : 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      printTitlesRow: resumen ? undefined : '1:4' };
    hoja.headerFooter = { oddFooter: '&LJunta de Agua El Portón&R&P / &N' };
  }
  return libro;
}

function pintarFila(hoja: Worksheet, numero: number, color: string, oscura = false): void {
  const fila = hoja.getRow(numero);
  for (let c = 1; c <= hoja.columnCount; c++) {
    const celda = fila.getCell(c);
    celda.style = { ...celda.style };
    celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
    celda.font = { name: 'Calibri', size: 11, bold: true, color: { argb: oscura ? 'FFFFFFFF' : 'FF1F2937' } };
  }
}

export async function descargarExcelPagos(datos: XLSX.WorkBook, nombre: string): Promise<void> {
  const libro = await prepararExcelPagos(datos);
  const contenido = await libro.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([contenido], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre;
  enlace.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
