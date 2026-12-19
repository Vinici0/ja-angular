import { Subject, of, throwError } from 'rxjs';
import { PaymentsPageComponent } from './payments-page.component';
import { prepararExcelPagos } from './payments-excel';
import { Workbook } from 'exceljs';

const datos = () => ({
  facturas: [
    { idCompra: 1, Fecha: '2024-01-03', Numero: '1', Nombre: 'Cliente uno', Total: 10, Descuento: 3, Iva: 1, FormaPago: 'Banco Austro', Usuario: 'Cajero A', Anulada: 0 },
    { idCompra: 2, Fecha: '2024-01-16', Numero: '2', Nombre: 'Cliente dos', Total: 6, FormaPago: 'Efectivo', Usuario: 'Cajero B', Anulada: 0 },
    { idCompra: 3, Fecha: '2024-01-03', Numero: '3', Nombre: 'Anulada banco', Total: 8, FormaPago: 'Banco Austro', Usuario: 'Cajero A', Anulada: 1 },
    { idCompra: 4, Fecha: '2024-01-03', Numero: '4', Nombre: 'Anulada efectivo', Total: 10, FormaPago: 'Efectivo', Usuario: 'Cajero B', Anulada: 1 },
  ],
  detalle: [
    { idCompra: 1, Categoria: 'Agua básico', Subtotal: 10 },
    { idCompra: 1, Categoria: 'Multas', Subtotal: 2 },
    { idCompra: 2, Categoria: 'Alcantarillado', Subtotal: 6 },
  ],
  meses: [{ idCompra: 1, Anio: 2023, Mes: 12, ValorPagado: 10 }],
  multas: [{ idMultaDetalle: 1, FechaPago: '2024-01-03', FechaMulta: '2023-12-31', Nombre: 'Cliente uno', Valor: 5 }],
});

describe('Reporte de pagos', () => {
  let pagina: PaymentsPageComponent;
  let servicio: jasmine.SpyObj<any>;
  beforeEach(() => {
    servicio = jasmine.createSpyObj('MeasureService', ['getPaymentsReport']);
    servicio.getPaymentsReport.and.returnValue(of(datos()));
    pagina = new PaymentsPageComponent(servicio, { detectChanges() {} } as any);
    pagina.desde = '2024-01-01';
    pagina.hasta = '2024-01-16';
    pagina.consultar();
  });
  afterEach(() => pagina.ngOnDestroy());

  it('suma facturas y multas una vez, con descuentos, IVA y anuladas', () => {
    expect(pagina.totalFacturas).toBe(2);
    expect(pagina.totalAnuladas).toBe(2);
    expect(pagina.totalCobradoFacturas).toBe(16);
    expect(pagina.totalIngresos).toBe(21);
    const wb = pagina.crearExcel();
    expect(wb.Sheets['Resumen']['B20'].v).toBe(0);
    expect(wb.Sheets['Comprobación']['H5'].v).toBe(0);
    expect(wb.Sheets['Comprobación']['I5'].v).toBe('Cuadra');
    pagina.incluirAnuladas = true;
    pagina.applyFilters();
    expect(pagina.dataSource.data.length).toBe(4);
    expect(pagina.totalIngresos).toBe(21);
    expect(pagina.crearExcel().Sheets['Pagos']['!ref']).toBe('A1:AA7');
  });

  it('aplica forma, cajero y búsqueda a las anuladas y al Excel', () => {
    pagina.formaPagoSel = 'Banco Austro';
    pagina.usuarioSel = 'Cajero A';
    pagina.applyFilters();
    expect(pagina.totalFacturas).toBe(1);
    expect(pagina.totalAnuladas).toBe(1);
    expect(pagina.totalIngresos).toBe(10);
    expect(pagina.cantidadMultas).toBe(0);
    const wb = pagina.crearExcel();
    expect(wb.Sheets['Anuladas']['!ref']).toBe('A1:K6');
    expect(wb.Sheets['Anuladas']['K5'].v).toBe('Banco Austro');
    expect(wb.Sheets['Resumen']['C8'].v).toContain('Excluidas');
    pagina.searchText = 'Anulada banco';
    pagina.applyFilters();
    expect(pagina.totalAnuladas).toBe(1);
    expect(pagina.totalFacturas).toBe(0);
    expect(pagina.puedeExportar).toBeTrue();
  });

  it('bloquea la exportación con fechas sin consultar o después de un error', () => {
    pagina.hasta = '2024-01-05';
    expect(pagina.fechasPendientes).toBeTrue();
    expect(pagina.puedeExportar).toBeFalse();
    expect(pagina.crearExcel().Sheets['Pagos']['A2'].v).toContain('16/01/2024');
    pagina.hasta = '2024-02-30';
    pagina.consultar();
    expect(servicio.getPaymentsReport).toHaveBeenCalledTimes(1);
    expect(pagina.error).toContain('válidas');
    expect(pagina.puedeExportar).toBeFalse();
  });

  it('limita la exportación a Excel a 12 meses', async () => {
    for (const [desde, hasta, excede] of [
      ['2024-01-01', '2024-12-31', false],
      ['2024-03-15', '2025-03-14', false],
      ['2024-01-01', '2025-01-01', true],
      ['2021-01-01', '2026-12-18', true],
    ] as const) {
      pagina.desdeConsultado = desde;
      pagina.hastaConsultado = hasta;
      expect(pagina.excedeRangoExcel).withContext(`${desde} a ${hasta}`).toBe(excede);
    }
    pagina.desde = pagina.desdeConsultado;
    pagina.hasta = pagina.hastaConsultado;
    await pagina.downloadExcel();
    expect(pagina.errorExportacion).toContain('12 meses');
  });

  it('descarta respuestas anteriores y cancela al destruir la pantalla', () => {
    const primera = new Subject<any>();
    const ultima = new Subject<any>();
    servicio.getPaymentsReport.and.returnValues(primera, ultima);
    pagina.consultar();
    pagina.hasta = '2024-01-05';
    pagina.consultar();
    ultima.next({ facturas: [], detalle: [], meses: [], multas: [] });
    primera.next(datos());
    expect(pagina.totalFacturas).toBe(0);
    expect(pagina.hastaConsultado).toBe('2024-01-05');
    expect(primera.observed).toBeFalse();
    pagina.ngOnDestroy();
    expect(ultima.observed).toBeFalse();
  });

  it('conserva el último rango exitoso y bloquea exportar tras un fallo de API', () => {
    servicio.getPaymentsReport.and.returnValue(throwError(() => ({ status: 401 })));
    pagina.hasta = '2024-01-05';
    pagina.consultar();
    expect(pagina.hastaConsultado).toBe('2024-01-16');
    expect(pagina.error).toContain('sesión');
    expect(pagina.loading).toBeFalse();
    expect(pagina.puedeExportar).toBeFalse();
  });

  it('exporta un período que solo contiene multas, sin rangos de fórmula vacíos', () => {
    servicio.getPaymentsReport.and.returnValue(of({ facturas: [], detalle: [], meses: [], multas: datos().multas }));
    pagina.consultar();
    expect(pagina.totalIngresos).toBe(5);
    expect(pagina.puedeExportar).toBeTrue();
    const wb = pagina.crearExcel();
    expect(wb.Sheets['Resumen']['B7'].v).toBe(0);
    expect(wb.Sheets['Resumen']['B9'].v).toBe(5);
    expect(wb.Sheets['Pagos']['E5'].f).toBeUndefined();
    expect(wb.Sheets['Resumen']['B26'].v).toBe(0);
  });

  it('señala diferencias por factura aunque se compensen en el total', () => {
    const modificados = datos();
    modificados.facturas[0].Total = 11;
    modificados.facturas[1].Total = 5;
    servicio.getPaymentsReport.and.returnValue(of(modificados));
    pagina.consultar();
    const wb = pagina.crearExcel();
    expect(wb.Sheets['Resumen']['B20'].v).toBe(0);
    expect(wb.Sheets['Resumen']['B26'].v).toBe(2);
    expect(wb.Sheets['Comprobación']['I5'].v).toBe('Revisar');
    expect(wb.Sheets['Comprobación']['I6'].v).toBe('Revisar');
  });

  it('conserva fechas, fórmulas, resultados, estilos, filtros y paneles al reabrir el Excel', async () => {
    const libro = await prepararExcelPagos(pagina.crearExcel());
    const reabierto = new Workbook();
    await reabierto.xlsx.load(await libro.xlsx.writeBuffer());
    expect(reabierto.worksheets.map((h) => h.name)).toEqual(['Resumen', 'Pagos', 'Multas cobradas', 'Anuladas', 'Detalle conceptos', 'Meses cancelados', 'Comprobación']);
    const resumen = reabierto.getWorksheet('Resumen')!;
    expect(resumen.getCell('B9').result).toBe(21);
    expect(resumen.getCell('B9').formula).toBe('SUM(B7:B8)');
    expect(resumen.getCell('B20').result).toBe(0);
    expect(resumen.getCell('B20').numFmt).toBe('#,##0.00');
    expect(resumen.getCell('B7').font.bold || false).toBeFalse();
    expect(resumen.getCell('B9').font.bold).toBeTrue();
    expect((resumen.getCell('B7').fill as any).fgColor?.argb).not.toBe('FFDCFCE7');
    expect(reabierto.getWorksheet('Pagos')!.getCell('E4').value).toBe('TOTAL (USD)');
    expect(reabierto.getWorksheet('Pagos')!.getCell('B5').value instanceof Date).toBeTrue();
    for (const [hoja, celda, esperado] of [
      ['Pagos', 'B5', '2024-01-03'],
      ['Pagos', 'B6', '2024-01-16'],
      ['Detalle conceptos', 'A5', '2024-01-03'],
      ['Meses cancelados', 'A5', '2024-01-03'],
      ['Anuladas', 'A5', '2024-01-03'],
      ['Multas cobradas', 'B5', '2024-01-03'],
      ['Multas cobradas', 'H5', '2023-12-31'],
    ]) {
      const fecha = reabierto.getWorksheet(hoja)!.getCell(celda).value as Date;
      expect(fecha.toISOString().slice(0, 10)).withContext(`${hoja}!${celda}`).toBe(esperado);
      expect(reabierto.getWorksheet(hoja)!.getCell(celda).numFmt).toBe('dd/mm/yyyy');
    }
    expect(reabierto.getWorksheet('Pagos')!.views[0].state).toBe('frozen');
    expect(reabierto.getWorksheet('Pagos')!.autoFilter).toBeTruthy();
    expect(reabierto.getWorksheet('Pagos')!.getCell('A4').font.bold).toBeTrue();
    expect(reabierto.getWorksheet('Comprobación')!.getCell('H5').result).toBe(0);
  });
});
