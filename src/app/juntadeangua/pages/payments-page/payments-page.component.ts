import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  OnInit,
  OnDestroy,
  ViewChild,
} from '@angular/core';
import { MatTableDataSource } from '@angular/material/table';
import { MatPaginator } from '@angular/material/paginator';
import { MatSort } from '@angular/material/sort';
import * as XLSX from 'xlsx';
import { Subscription } from 'rxjs';
import { MeasureServiceTsService } from '../../services/measure.service.ts.service';

/* ------------------------------------------------------------------ *
 * Reporte de pagos
 *
 * Cada pago que se cobra en ventanilla genera una factura (ver ticket):
 *   Compra (cabecera) + DetCompra (CON BAS AGUA, CONS EXC AGUA, SER.ALC…)
 *   JA_PagoLote -> forma de pago / condonación
 *   JA_Pago -> JA_Medida -> meses de consumo cancelados
 * Las multas se cobran aparte (JA_MultaDetalle.pagado = 1).
 * ------------------------------------------------------------------ */

interface FacturaApi {
  idCompra: number;
  Fecha: string;
  FechaEditado: string | null;
  SerieFactura: string | null;
  Numero: string | null;
  AutFactura: string | null;
  idCliente: number;
  Nombre: string | null;
  Ruc: string | null;
  Email: string | null;
  Celular: string | null;
  Direccion: string | null;
  Manzana: string | null;
  Lote: string | null;
  Medidor: string | null;
  SubtotalIva: number;
  SubtotalCero: number;
  Descuento: number;
  Iva: number;
  Total: number;
  Anulada: number;
  Usuario: string | null;
  Estacion: string | null;
  idPagoLote: number | null;
  PagoRegistrado: number | null;
  Condonacion: number;
  FormaPago: string | null;
}

interface DetalleApi {
  idCompra: number;
  idDetCompra: number;
  CodigoArticulo: string | null;
  Articulo: string | null;
  Notas: string | null;
  Cantidad: number;
  Precio: number;
  Subtotal: number;
  Categoria: Categoria;
}

interface MesApi {
  idCompra: number;
  idPagoLote: number;
  idPago: number;
  idMedida: number | null;
  Anio: number | null;
  Mes: number | null;
  LecturaAnterior: number | null;
  LecturaActual: number | null;
  Consumo: number;
  Basico: number;
  Excedente: number;
  Alcantarillado: number;
  TotalPlanilla: number;
  ValorPagado: number;
  SaldoActual: number;
}

interface MultaApi {
  idMultaDetalle: number;
  FechaPago: string;
  FechaMulta: string | null;
  idCliente: number;
  Nombre: string | null;
  Ruc: string | null;
  Manzana: string | null;
  Lote: string | null;
  TipoMulta: string | null;
  Descripcion: string | null;
  Valor: number;
}

type Categoria =
  | 'Agua básico'
  | 'Agua excedente'
  | 'Alcantarillado'
  | 'Multas'
  | 'Otros servicios';

/** Fila de la tabla / hoja "Pagos": factura + totales por concepto. */
interface PagoRow extends FacturaApi {
  NumeroFactura: string;
  aguaBasico: number;
  aguaExcedente: number;
  alcantarillado: number;
  multasFactura: number;
  otros: number;
  subtotal: number;
  periodos: string;
  mesesCancelados: number;
  estado: 'Pagada' | 'Anulada';
}

const MESES = [
  'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
  'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic',
];
const MESES_LARGOS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];
const FMT_MONEDA = '#,##0.00';

@Component({
  selector: 'app-payments-page',
  templateUrl: './payments-page.component.html',
  styleUrls: ['./payments-page.component.css'],
})
export class PaymentsPageComponent implements OnInit, AfterViewInit, OnDestroy {
  dataSource = new MatTableDataSource<PagoRow>([]);
  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  // Filtros
  desde = '';
  hasta = '';
  searchText = '';
  formaPagoSel = '';
  usuarioSel = '';
  incluirAnuladas = false;

  exportando = false;
  loading = false;
  error = '';
  errorExportacion = '';
  consultado = false;
  desdeConsultado = '';
  hastaConsultado = '';
  private consulta?: Subscription;

  get fechasPendientes(): boolean {
    return this.consultado && (this.desde !== this.desdeConsultado || this.hasta !== this.hastaConsultado);
  }

  /** Meses máximos que se pueden exportar a Excel en una sola descarga. */
  readonly maxMesesExcel = 12;

  /**
   * El Excel se arma en el navegador; con rangos de varios años la pestaña se
   * queda sin memoria. Permite hasta 12 meses (p. ej. 01/01 al 31/12).
   */
  get excedeRangoExcel(): boolean {
    if (!this.desdeConsultado || !this.hastaConsultado) return false;
    const [y, m, d] = this.desdeConsultado.split('-').map(Number);
    const limite = new Date(Date.UTC(y, m - 1 + this.maxMesesExcel, d - 1)).toISOString().slice(0, 10);
    return this.hastaConsultado > limite;
  }

  get puedeExportar(): boolean {
    return this.consultado && !this.exportando && !this.loading && !this.fechasPendientes && !this.error &&
      (this.totalFacturas > 0 || this.totalAnuladas > 0 || this.cantidadMultas > 0);
  }

  ngOnDestroy(): void {
    this.consulta?.unsubscribe();
  }


  // Datos crudos del último rango consultado
  private pagos: PagoRow[] = [];
  private detalle: DetalleApi[] = [];
  private meses: MesApi[] = [];
  multas: MultaApi[] = [];
  formasPago: string[] = [];
  usuarios: string[] = [];

  // Totales del resultado filtrado (solo facturas pagadas)
  totalFacturas = 0;
  totalAnuladas = 0;
  totalAguaBasico = 0;
  totalAguaExcedente = 0;
  totalAlcantarillado = 0;
  totalOtros = 0;
  totalDescuento = 0;
  totalCobradoFacturas = 0;
  totalMultas = 0;
  cantidadMultas = 0;
  /** true cuando hay filtro de forma de pago/usuario: las multas no tienen esos datos. */
  multasExcluidas = false;
  totalIngresos = 0;

  displayedColumns: string[] = [
    'index',
    'Fecha',
    'NumeroFactura',
    'Nombre',
    'Manzana',
    'Lote',
    'periodos',
    'aguaBasico',
    'aguaExcedente',
    'alcantarillado',
    'otros',
    'Total',
    'FormaPago',
    'estado',
  ];

  constructor(
    private measureService: MeasureServiceTsService,
    private cd: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    // Por defecto: mes en curso
    const hoy = new Date();
    this.desde = this.isoDate(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
    this.hasta = this.isoDate(hoy);
    this.consultar();
  }

  ngAfterViewInit(): void {
    this.dataSource.paginator = this.paginator;
    this.dataSource.sort = this.sort;
  }

  // ------------------------------------------------------------------ datos
  setRango(tipo: 'hoy' | 'mes' | 'mesAnterior' | 'anio'): void {
    if (this.loading) return;
    const hoy = new Date();
    const y = hoy.getFullYear();
    const m = hoy.getMonth();
    switch (tipo) {
      case 'hoy':
        this.desde = this.hasta = this.isoDate(hoy);
        break;
      case 'mes':
        this.desde = this.isoDate(new Date(y, m, 1));
        this.hasta = this.isoDate(hoy);
        break;
      case 'mesAnterior':
        this.desde = this.isoDate(new Date(y, m - 1, 1));
        this.hasta = this.isoDate(new Date(y, m, 0));
        break;
      case 'anio':
        this.desde = this.isoDate(new Date(y, 0, 1));
        this.hasta = this.isoDate(hoy);
        break;
    }
    this.consultar();
  }

  consultar(): void {
    // Solo la última consulta puede actualizar los datos o el rango exportado.
    this.consulta?.unsubscribe();
    this.loading = false;
    if (!this.esFecha(this.desde) || !this.esFecha(this.hasta)) {
      this.error = 'Ingrese dos fechas válidas.';
      return;
    }
    if (this.desde > this.hasta) {
      this.error = 'La fecha "Desde" no puede ser mayor que "Hasta".';
      return;
    }
    const desde = this.desde;
    const hasta = this.hasta;
    this.loading = true;
    this.error = '';
    this.consulta = this.measureService.getPaymentsReport(desde, hasta).subscribe({
      next: (data) => {
        this.procesar(data);
        this.desdeConsultado = desde;
        this.hastaConsultado = hasta;
        this.loading = false;
        this.consultado = true;
        this.cd.detectChanges();
      },
      error: (err) => {
        this.loading = false;
        this.error = err?.status === 401
          ? 'Su sesión venció. Inicie sesión nuevamente para consultar el reporte.'
          : err?.error?.msg || 'No se pudo obtener el reporte de pagos.';
        this.cd.detectChanges();
      },
    });
  }

  private esFecha(valor: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor < '0001-01-01' || valor >= '9999-12-31') return false;
    const fecha = new Date(valor + 'T00:00:00Z');
    return Number.isFinite(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
  }

  private procesar(data: any): void {
    const facturas: FacturaApi[] = data?.facturas ?? [];
    this.detalle = (data?.detalle ?? []).map((d: DetalleApi) => ({
      ...d,
      Cantidad: Number(d.Cantidad) || 0,
      Precio: Number(d.Precio) || 0,
      Subtotal: Number(d.Subtotal) || 0,
    }));
    this.meses = data?.meses ?? [];
    this.multas = (data?.multas ?? []).map((m: MultaApi) => ({
      ...m,
      Valor: Number(m.Valor) || 0,
    }));

    // Agrupar líneas y meses por factura
    const lineasPorFactura = new Map<number, DetalleApi[]>();
    for (const d of this.detalle) {
      const arr = lineasPorFactura.get(d.idCompra) ?? [];
      arr.push(d);
      lineasPorFactura.set(d.idCompra, arr);
    }
    const mesesPorFactura = new Map<number, MesApi[]>();
    for (const m of this.meses) {
      const arr = mesesPorFactura.get(m.idCompra) ?? [];
      arr.push(m);
      mesesPorFactura.set(m.idCompra, arr);
    }

    this.pagos = facturas.map((f) => {
      const lineas = lineasPorFactura.get(f.idCompra) ?? [];
      const suma = (cat: Categoria) =>
        this.round(
          lineas
            .filter((l) => l.Categoria === cat)
            .reduce((s, l) => s + l.Subtotal, 0)
        );
      const mesesF = mesesPorFactura.get(f.idCompra) ?? [];
      return {
        ...f,
        Nombre: (f.Nombre || '').trim(),
        Usuario: (f.Usuario || '').trim(),
        FormaPago: (f.FormaPago || '').trim(),
        SubtotalIva: Number(f.SubtotalIva) || 0,
        SubtotalCero: Number(f.SubtotalCero) || 0,
        Descuento: Number(f.Descuento) || 0,
        Iva: Number(f.Iva) || 0,
        Total: Number(f.Total) || 0,
        Condonacion: Number(f.Condonacion) || 0,
        NumeroFactura: this.numeroFactura(f),
        aguaBasico: suma('Agua básico'),
        aguaExcedente: suma('Agua excedente'),
        alcantarillado: suma('Alcantarillado'),
        multasFactura: suma('Multas'),
        otros: suma('Otros servicios'),
        subtotal: this.round(lineas.reduce((s, l) => s + l.Subtotal, 0)),
        periodos: this.periodos(lineas, mesesF),
        mesesCancelados: mesesF.length,
        estado: f.Anulada ? 'Anulada' : 'Pagada',
      } as PagoRow;
    });

    this.formasPago = this.unicos(this.pagos.map((p) => p.FormaPago));
    this.usuarios = this.unicos(this.pagos.map((p) => p.Usuario));
    if (!this.formasPago.includes(this.formaPagoSel)) this.formaPagoSel = '';
    if (!this.usuarios.includes(this.usuarioSel)) this.usuarioSel = '';
    this.applyFilters();
  }

  applyFilters(): void {
    const coincidentes = this.pagos.filter((p) => this.coincideFactura(p));
    const filtrados = coincidentes.filter((p) => this.incluirAnuladas || !p.Anulada);

    this.dataSource.data = filtrados;
    if (this.paginator) this.paginator.firstPage();

    const pagadas = filtrados.filter((p) => !p.Anulada);
    const sum = (fn: (p: PagoRow) => number) =>
      this.round(pagadas.reduce((s, p) => s + fn(p), 0));
    this.totalFacturas = pagadas.length;
    this.totalAnuladas = coincidentes.filter((p) => p.Anulada).length;
    this.totalAguaBasico = sum((p) => p.aguaBasico);
    this.totalAguaExcedente = sum((p) => p.aguaExcedente);
    this.totalAlcantarillado = sum((p) => p.alcantarillado);
    this.totalOtros = sum((p) => p.otros + p.multasFactura);
    this.totalDescuento = sum((p) => p.Descuento);
    this.totalCobradoFacturas = sum((p) => p.Total);
    // Las multas no tienen forma de pago/usuario: con esos filtros se excluyen.
    const multas = this.multasFiltradas();
    this.multasExcluidas = !!(this.formaPagoSel || this.usuarioSel);
    this.cantidadMultas = multas.length;
    this.totalMultas = this.round(multas.reduce((s, m) => s + m.Valor, 0));
    this.totalIngresos = this.round(this.totalCobradoFacturas + this.totalMultas);
  }

  /** Mismos criterios para tabla, contador de anuladas y todas las hojas. */
  private coincideFactura(p: PagoRow): boolean {
    if (this.formaPagoSel && p.FormaPago !== this.formaPagoSel) return false;
    if (this.usuarioSel && p.Usuario !== this.usuarioSel) return false;
    const text = this.searchText.trim().toLowerCase();
    return !text || [p.Nombre, p.Ruc, p.Email, p.Manzana, p.Lote, p.Medidor,
      p.NumeroFactura, p.periodos].map((v) => (v || '').toLowerCase()).join(' ').includes(text);
  }

  onSearch(event: Event): void {
    this.searchText = (event.target as HTMLInputElement).value;
    this.applyFilters();
  }

  limpiarFiltros(): void {
    this.searchText = '';
    this.formaPagoSel = '';
    this.usuarioSel = '';
    this.incluirAnuladas = false;
    this.applyFilters();
  }

  get pageOffset(): number {
    return this.paginator
      ? this.paginator.pageIndex * this.paginator.pageSize
      : 0;
  }

  private multasFiltradas(): MultaApi[] {
    if (this.formaPagoSel || this.usuarioSel) return [];
    const text = this.searchText.trim().toLowerCase();
    if (!text) return this.multas;
    return this.multas.filter((m) =>
      [m.Nombre, m.Ruc, m.Manzana, m.Lote, m.TipoMulta]
        .map((v) => (v || '').toString().toLowerCase())
        .join(' ')
        .includes(text)
    );
  }

  // ------------------------------------------------------------ helpers
  private isoDate(d: Date): string {
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${mm}-${dd}`;
  }

  /** 'YYYY-MM-DD' -> 'DD/MM/YYYY' */
  fechaEc(iso: string | null): string {
    if (!iso) return '';
    const [y, m, d] = iso.substring(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }

  /** 'YYYY-MM-DD' -> Date local (para celdas de fecha en Excel). */
  private toDate(iso: string | null): Date | string {
    if (!iso) return '';
    const [y, m, d] = iso.substring(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  private round(n: number): number {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  private unicos(valores: (string | null)[]): string[] {
    return Array.from(
      new Set(valores.map((v) => (v || '').trim()).filter((v) => v !== ''))
    ).sort((a, b) => a.localeCompare(b, 'es'));
  }

  /** Formato del ticket: 001012-0000058319 */
  private numeroFactura(f: FacturaApi): string {
    const serie = (f.SerieFactura || '').trim();
    const num = (f.Numero || '').toString().trim();
    if (!num) return serie;
    const numPad = /^\d+$/.test(num) ? num.padStart(10, '0') : num;
    return serie ? `${serie}-${numPad}` : numPad;
  }

  /**
   * Periodos cobrados: de los meses cancelados (JA_Medida), o de las notas de
   * la línea ("Nov 2026 bás"), o en último caso del nombre del artículo.
   */
  private periodos(lineas: DetalleApi[], meses: MesApi[]): string {
    const set = new Set<string>();
    for (const m of meses) {
      if (m.Anio && m.Mes) set.add(`${MESES[m.Mes - 1]} ${m.Anio}`);
    }
    if (!set.size) {
      for (const l of lineas) {
        const match = (l.Notas || '').match(/^([A-Za-zÁÉÍÓÚáéíóú]{3})\w*\s+(\d{4})/);
        if (match) set.add(`${match[1]} ${match[2]}`);
      }
    }
    if (!set.size) {
      // Alcantarillado/otros sin notas: el periodo viene en el nombre
      // del artículo (p. ej. "SERV.ALCANTARILL DIC", "SER.ALC NOV2026").
      for (const l of lineas) {
        if (l.Articulo) set.add(this.periodoArticulo(l));
      }
    }
    return this.agruparPeriodos(Array.from(set));
  }

  /**
   * Compacta periodos que comparten año o prefijo:
   * ["Nov 2023","Dic 2023"] -> "Nov, Dic 2023"; ["Alc. Nov","Alc. Dic"] -> "Alc. Nov, Dic".
   */
  private agruparPeriodos(items: string[]): string {
    const conAnio = new Map<string, string[]>(); // año -> meses
    const conPrefijo = new Map<string, string[]>(); // "Alc." -> meses
    const otros: string[] = [];
    for (const it of items) {
      let m = it.match(/^(\S{3}) (\d{4})$/);
      if (m) {
        conAnio.set(m[2], [...(conAnio.get(m[2]) ?? []), m[1]]);
        continue;
      }
      m = it.match(/^(\S+\.?) (\S{3}(?: \d{4})?)$/);
      if (m) {
        conPrefijo.set(m[1], [...(conPrefijo.get(m[1]) ?? []), m[2]]);
        continue;
      }
      otros.push(it);
    }
    const partes = [
      ...Array.from(conAnio, ([anio, meses]) => `${meses.join(', ')} ${anio}`),
      ...Array.from(conPrefijo, ([pref, meses]) => `${pref} ${meses.join(', ')}`),
      ...otros,
    ];
    return partes.join(' · ');
  }

  /**
   * Abrevia el nombre del artículo cuando trae el mes:
   * "SERV.ALCANTARILL DIC" -> "Alc. Dic", "SER.ALC NOV2026" -> "Alc. Nov 2026".
   */
  private periodoArticulo(l: DetalleApi): string {
    const nombre = (l.Articulo || '').replace(/\s+/g, ' ').trim();
    const m = nombre
      .toUpperCase()
      .match(/\b(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|OCT|NOV|DIC)[A-Z]*\.?\s*(\d{4})?\b/);
    if (!m) return nombre;
    const mes = m[1].charAt(0) + m[1].slice(1).toLowerCase();
    const prefijo = l.Categoria === 'Alcantarillado' ? 'Alc.' : nombre.split(' ')[0];
    return `${prefijo} ${mes}${m[2] ? ' ' + m[2] : ''}`;
  }

  // ------------------------------------------------------------ Excel
  async downloadExcel(): Promise<void> {
    if (!this.puedeExportar) return;
    if (this.excedeRangoExcel) {
      this.errorExportacion = `El Excel admite hasta ${this.maxMesesExcel} meses. ` +
        'Para un período mayor, consulte y exporte un año a la vez.';
      return;
    }
    // Capturar el archivo antes de esperar la carga del exportador.
    const wb = this.crearExcel();
    const nombre = `reporte_pagos_${this.desdeConsultado}_al_${this.hastaConsultado}.xlsx`;
    this.exportando = true;
    this.errorExportacion = '';
    try {
      const { descargarExcelPagos } = await import('./payments-excel');
      await descargarExcelPagos(wb, nombre);
    } catch (e) {
      console.error('[Reporte de pagos] Error al generar el Excel:', e);
      this.errorExportacion = 'No se pudo generar el Excel. Intente exportarlo nuevamente.';
    } finally {
      this.exportando = false;
      this.cd.detectChanges();
    }
  }

  crearExcel(): XLSX.WorkBook {
    // Pagos contiene solo cobros. Las anuladas se consultan por separado, con
    // los mismos filtros, independientemente del interruptor de la tabla.
    const pagadas = this.pagos.filter((p) => !p.Anulada && this.coincideFactura(p));
    const filas = this.sort ? this.dataSource.sortData([...pagadas], this.sort) : pagadas;
    const anuladas = this.pagos.filter((p) => p.Anulada && this.coincideFactura(p));
    const idsFiltrados = new Set(filas.map((p) => p.idCompra));
    const porId = new Map(this.pagos.map((p) => [p.idCompra, p]));
    const multas = this.multasFiltradas();
    const rango = `Del ${this.fechaEc(this.desdeConsultado)} al ${this.fechaEc(this.hastaConsultado)}`;
    const generado = `Generado: ${new Date().toLocaleString('es-EC')}`;
    const filtros = this.descripcionFiltros();

    const wb = XLSX.utils.book_new();

    // Fórmulas con resultado inicial para poder leer el archivo sin recalcular.
    const formula = (f: string, v: number): XLSX.CellObject => ({ t: 'n', f, v });
    const totalIva = this.round(pagadas.reduce((n, p) => n + p.Iva, 0));
    const totalConceptos = this.round(pagadas.reduce((n, p) => n + p.subtotal, 0));
    const totalEsperado = this.round(totalConceptos - this.totalDescuento + totalIva);
    const diferencias = pagadas.filter((p) => this.round(p.subtotal - p.Descuento + p.Iva - p.Total) !== 0);
    const ultimaPago = filas.length + 5;
    const ultimaMulta = multas.length + 5;

    // 1) Resumen: responder primero cuánto se cobró y cómo se obtiene.
    const resumen: any[][] = [
      ['REPORTE DE PAGOS'],
      [rango],
      [filtros],
      ['Junta Administradora de Agua Potable El Portón. Importes en USD.'],
      [],
      ['RECAUDACIÓN', 'Importe (USD)', 'Qué incluye'],
      ['Facturas pagadas', formula(`Pagos!E${ultimaPago}`, this.totalCobradoFacturas), 'Cobros de facturas vigentes. Las anuladas no suman.'],
      ['Multas cobradas aparte', formula(`'Multas cobradas'!J${ultimaMulta}`, this.totalMultas),
        this.multasExcluidas ? 'Excluidas: no registran forma de pago ni cajero para aplicar este filtro.' : 'Cobros independientes de las facturas.'],
      ['TOTAL INGRESOS', formula('SUM(B7:B8)', this.totalIngresos), 'Facturas pagadas + multas cobradas aparte.'],
      [],
      ['DESGLOSE DE LAS FACTURAS', 'Importe (USD)', 'Cómo se obtiene el cobro'],
      ['Agua básico', formula(`Pagos!L${ultimaPago}`, this.totalAguaBasico), 'Consumo básico facturado.'],
      ['Agua excedente', formula(`Pagos!M${ultimaPago}`, this.totalAguaExcedente), 'Consumo adicional facturado.'],
      ['Alcantarillado', formula(`Pagos!N${ultimaPago}`, this.totalAlcantarillado), 'Servicio de alcantarillado facturado.'],
      ['Otros conceptos facturados', formula(`Pagos!O${ultimaPago}`, this.totalOtros), 'Otros servicios y multas incluidas en una factura.'],
      ['Subtotal de conceptos', formula('SUM(B12:B15)', totalConceptos), 'Importes antes de descuentos e IVA.'],
      ['Descuentos (se restan)', formula(`Pagos!P${ultimaPago}`, this.totalDescuento), 'Ya están descontados del total de facturas.'],
      ['IVA (se suma)', formula(`Pagos!Q${ultimaPago}`, totalIva), 'Impuesto registrado en las facturas.'],
      ['Total calculado de facturas', formula('B16-B17+B18', totalEsperado), 'Subtotal de conceptos - descuentos + IVA.'],
      ['Diferencia con el total cobrado', formula('ROUND(B19-B7,2)', this.round(totalEsperado - this.totalCobradoFacturas)), 'Debe ser 0,00. Revise Comprobación si hay diferencias.'],
      [],
      ['DOCUMENTOS', 'Cantidad', 'Alcance de los filtros'],
      ['Facturas pagadas', pagadas.length, 'Incluidas en Pagos y en el total de ingresos.'],
      ['Facturas anuladas', anuladas.length, 'Solo en Anuladas. Coinciden con los filtros y no suman a ingresos.'],
      ['Multas cobradas aparte', multas.length, this.multasExcluidas ? 'No aplican con filtro de forma de pago o cajero.' : 'Incluidas en Multas cobradas.'],
      ['Facturas con diferencia', filas.length
        ? formula(`COUNTIF('Comprobación'!I5:I${filas.length + 4},"Revisar")`, diferencias.length)
        : 0, 'Comparación individual en Comprobación. El total original se conserva.'],
      [],
      ['CÓMO REVISAR EL ARCHIVO', '', 'Contenido'],
      ['Pagos', '', 'Una fila por factura pagada. Incluye el total y su desglose.'],
      ['Multas cobradas', '', 'Cobros aparte que se agregan a las facturas.'],
      ['Anuladas', '', 'Documentos informativos. No representan ingresos.'],
      ['Detalle conceptos', '', 'Líneas de servicio que componen cada factura pagada.'],
      ['Meses cancelados', '', 'Meses de consumo vinculados al pago. Es detalle, no otro ingreso.'],
      ['Comprobación', '', 'Contrasta conceptos, descuentos e IVA contra cada factura.'],
      [generado],
      [],
    ];

    const agrupar = (
      titulo: string,
      clave: (p: PagoRow) => string,
      ordenar?: (a: string, b: string) => number
    ) => {
      const mapa = new Map<string, PagoRow[]>();
      for (const p of pagadas) {
        const k = clave(p) || '(sin dato)';
        mapa.set(k, [...(mapa.get(k) ?? []), p]);
      }
      const keys = Array.from(mapa.keys()).sort(ordenar);
      resumen.push([
        titulo, 'N° facturas', 'Agua básico', 'Agua excedente',
        'Alcantarillado', 'Otros', 'Descuento', 'Total cobrado',
      ]);
      for (const k of keys) {
        const ps = mapa.get(k)!;
        const s = (fn: (p: PagoRow) => number) =>
          this.round(ps.reduce((acc, p) => acc + fn(p), 0));
        resumen.push([
          k, ps.length, s((p) => p.aguaBasico), s((p) => p.aguaExcedente),
          s((p) => p.alcantarillado), s((p) => p.otros + p.multasFactura),
          s((p) => p.Descuento), s((p) => p.Total),
        ]);
      }
      resumen.push([
        'TOTAL', pagadas.length, this.totalAguaBasico, this.totalAguaExcedente,
        this.totalAlcantarillado, this.totalOtros, this.totalDescuento,
        this.totalCobradoFacturas,
      ]);
      resumen.push([]);
    };

    agrupar('Por día', (p) => this.fechaEc(p.Fecha), (a, b) =>
      a.split('/').reverse().join('').localeCompare(b.split('/').reverse().join(''))
    );
    agrupar('Por mes de cobro', (p) => {
      const [y, m] = p.Fecha.split('-');
      return `${y}-${m} ${MESES_LARGOS[Number(m) - 1]}`;
    });
    agrupar('Por forma de pago', (p) => p.FormaPago || '');
    agrupar('Por usuario (cajero)', (p) => p.Usuario || '');

    const wsResumen = XLSX.utils.aoa_to_sheet(resumen);
    this.formatoMoneda(wsResumen, [1], (fila) => (fila >= 6 && fila <= 19));
    this.formatoMoneda(wsResumen, [2, 3, 4, 5, 6, 7], (fila) => fila >= 36);
    wsResumen['!cols'] = [
      { wch: 44 }, { wch: 19 }, { wch: 18 }, { wch: 18 },
      { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 20 },
    ];
    wsResumen['!merges'] = [
      ...[0, 1, 2, 3, 34].map((r) => ({ s: { r, c: 0 }, e: { r, c: 7 } })),
      ...resumen.slice(0, 34).flatMap((fila, r) => fila[2]
        ? [{ s: { r, c: 2 }, e: { r, c: 7 } }] : []),
    ];
    XLSX.utils.book_append_sheet(wb, wsResumen, 'Resumen');

    // 2) Pagos (una fila por factura) ---------------------------------
    const headPagos = [
      '#', 'Fecha', 'N° Factura', 'Cliente', 'TOTAL (USD)', 'Forma de pago',
      'Usuario', 'Periodos cobrados', 'Manzana', 'Lote', 'Medidor',
      'Agua básico', 'Agua excedente', 'Alcantarillado', 'Otros conceptos',
      'Descuento', 'IVA', 'Subtotal 0%', 'Subtotal IVA', 'Cédula / RUC',
      'Autorización SRI', 'Correo', 'Celular', 'Estación', 'Hora última edición',
      'Meses vinculados', 'Estado',
    ];
    const filasPagos = filas.map((p, i) => [
      i + 1, this.toDate(p.Fecha), p.NumeroFactura, p.Nombre, p.Total,
      p.FormaPago || '', p.Usuario || '', p.periodos, p.Manzana || '',
      p.Lote || '', p.Medidor || '', p.aguaBasico, p.aguaExcedente,
      p.alcantarillado, this.round(p.otros + p.multasFactura), p.Descuento,
      p.Iva, p.SubtotalCero, p.SubtotalIva, p.Ruc || '', p.AutFactura || '',
      p.Email || '', p.Celular || '', p.Estacion || '',
      (p.FechaEditado || '').substring(11, 16), p.mesesCancelados, p.estado,
    ]);
    const totPagos = [
      '', '', '', 'TOTAL PAGADAS', this.totalCobradoFacturas, '', '', '', '', '', '',
      this.totalAguaBasico, this.totalAguaExcedente, this.totalAlcantarillado,
      this.totalOtros, this.totalDescuento, totalIva,
      this.round(pagadas.reduce((s, p) => s + p.SubtotalCero, 0)),
      this.round(pagadas.reduce((s, p) => s + p.SubtotalIva, 0)),
      '', '', '', '', '', '', pagadas.reduce((s, p) => s + p.mesesCancelados, 0), '',
    ];
    this.agregarHoja(wb, 'Pagos', 'FACTURAS PAGADAS (USD)', rango, headPagos,
      filasPagos, totPagos, [4, 11, 12, 13, 14, 15, 16, 17, 18], [1],
      [6, 12, 23, 40, 19, 20, 20, 28, 12, 12, 16, 18, 18, 18, 20, 18, 16,
        18, 18, 18, 28, 30, 18, 20, 20, 18, 14]);

    // 3) Detalle por concepto (líneas de la factura) -------------------
    const headDet = [
      'Fecha', 'N° Factura', 'Cliente', 'Medidor', 'Manzana', 'Lote',
      'Categoría', 'Código', 'Concepto', 'Detalle', 'Cantidad',
      'Precio', 'Subtotal', 'Estado',
    ];
    const lineas = this.detalle.filter((d) => idsFiltrados.has(d.idCompra));
    const filasDet = lineas.map((d) => {
      const p = porId.get(d.idCompra)!;
      return [
        this.toDate(p.Fecha), p.NumeroFactura, p.Nombre, p.Medidor || '',
        p.Manzana || '', p.Lote || '', d.Categoria, d.CodigoArticulo || '',
        d.Articulo || '', d.Notas || '', d.Cantidad, d.Precio, d.Subtotal,
        p.estado,
      ];
    });
    const totDet = [
      '', '', 'TOTAL PAGADAS', '', '', '', '', '', '', '', '', '',
      this.round(lineas.filter((d) => !porId.get(d.idCompra)!.Anulada)
        .reduce((s, d) => s + d.Subtotal, 0)), '',
    ];
    this.agregarHoja(wb, 'Detalle conceptos', 'DETALLE POR CONCEPTO', rango,
      headDet, filasDet, totDet, [11, 12], [0],
      [11, 17, 34, 12, 8, 6, 16, 10, 30, 16, 9, 9, 10, 9]);

    // 4) Meses de consumo cancelados ---------------------------------
    const headMeses = [
      'Fecha pago', 'N° Factura', 'Cliente', 'Medidor', 'Manzana', 'Lote',
      'Año', 'Mes', 'Lectura anterior', 'Lectura actual', 'Consumo m³',
      'Básico', 'Excedente', 'Alcantarillado', 'Total planilla',
      'Valor pagado', 'Saldo pendiente', 'Estado',
    ];
    const mesesF = this.meses.filter((m) => idsFiltrados.has(m.idCompra));
    const filasMeses = mesesF.map((m) => {
      const p = porId.get(m.idCompra)!;
      return [
        this.toDate(p.Fecha), p.NumeroFactura, p.Nombre, p.Medidor || '',
        p.Manzana || '', p.Lote || '', m.Anio ?? '',
        m.Mes ? MESES_LARGOS[m.Mes - 1] : '', m.LecturaAnterior ?? '',
        m.LecturaActual ?? '', Number(m.Consumo) || 0, Number(m.Basico) || 0,
        Number(m.Excedente) || 0, Number(m.Alcantarillado) || 0,
        Number(m.TotalPlanilla) || 0, Number(m.ValorPagado) || 0,
        Number(m.SaldoActual) || 0, p.estado,
      ];
    });
    const mesesPagados = mesesF.filter((m) => !porId.get(m.idCompra)!.Anulada);
    const totMeses = [
      '', '', 'TOTAL PAGADAS', '', '', '', '', mesesPagados.length + ' meses',
      '', '', '', '', '', '', '',
      this.round(mesesPagados.reduce((s, m) => s + (Number(m.ValorPagado) || 0), 0)),
      '', '',
    ];
    this.agregarHoja(wb, 'Meses cancelados', 'MESES DE CONSUMO CANCELADOS',
      rango, headMeses, filasMeses, totMeses,
      [11, 12, 13, 14, 15, 16], [0],
      [11, 17, 34, 12, 8, 6, 6, 11, 10, 10, 10, 9, 10, 12, 12, 12, 12, 9]);

    // 5) Multas cobradas ----------------------------------------------
    const headMultas = [
      '#', 'Fecha pago', 'Cliente', 'Cédula / RUC', 'Manzana', 'Lote',
      'Tipo de multa', 'Fecha multa', 'Descripción', 'Valor',
    ];
    const filasMultas = multas.map((m, i) => [
      i + 1, this.toDate(m.FechaPago), (m.Nombre || '').trim(), m.Ruc || '',
      m.Manzana || '', m.Lote || '', m.TipoMulta || '',
      this.toDate(m.FechaMulta), m.Descripcion || '', m.Valor,
    ]);
    const totMultas = ['', '', 'TOTAL', '', '', '', '', '', '', this.totalMultas];
    this.agregarHoja(wb, 'Multas cobradas', 'MULTAS COBRADAS', rango,
      headMultas, filasMultas, totMultas, [9], [1, 7],
      [5, 11, 34, 14, 8, 6, 32, 11, 24, 10]);

    // 6) Facturas anuladas --------------------------------------------
    const headAnul = [
      'Fecha', 'N° Factura', 'Cliente', 'Cédula / RUC', 'Medidor', 'Manzana',
      'Lote', 'Total anulado (USD)', 'Usuario', 'Última edición (no acredita fecha de anulación)', 'Forma de pago',
    ];
    const filasAnul = anuladas.map((p) => [
      this.toDate(p.Fecha), p.NumeroFactura, p.Nombre, p.Ruc || '',
      p.Medidor || '', p.Manzana || '', p.Lote || '', p.Total,
      p.Usuario || '', p.FechaEditado || '', p.FormaPago || '',
    ]);
    const totAnul = [
      '', '', 'TOTAL ANULADO', '', '', '', '',
      this.round(anuladas.reduce((s, p) => s + p.Total, 0)), '', '', '',
    ];
    this.agregarHoja(wb, 'Anuladas', 'FACTURAS ANULADAS (NO SUMAN AL TOTAL)',
      rango, headAnul, filasAnul, totAnul, [7], [0],
      [12, 22, 38, 16, 14, 10, 8, 20, 18, 28, 20]);

    // 7) Conciliación por factura, sin alterar el valor original cobrado.
    const controles = filas.map((p) => {
      const esperado = this.round(p.subtotal - p.Descuento + p.Iva);
      const diferencia = this.round(esperado - p.Total);
      return [p.NumeroFactura, p.Nombre, p.subtotal, p.Descuento, p.Iva,
        esperado, p.Total, diferencia, diferencia === 0 ? 'Cuadra' : 'Revisar'];
    });
    this.agregarHoja(wb, 'Comprobación', 'COMPROBACIÓN DE FACTURAS PAGADAS', rango,
      ['N° Factura', 'Cliente', 'Conceptos (USD)', 'Descuento (USD)', 'IVA (USD)',
        'Calculado (USD)', 'Cobrado (USD)', 'Diferencia (USD)', 'Resultado'],
      controles, ['TOTAL', '', totalConceptos, this.totalDescuento, totalIva,
        totalEsperado, this.totalCobradoFacturas, this.round(totalEsperado - this.totalCobradoFacturas),
        diferencias.length ? `${diferencias.length} por revisar` : 'Cuadra'],
      [2, 3, 4, 5, 6, 7], [], [22, 40, 20, 20, 18, 20, 20, 20, 20]);
    const wsControl = wb.Sheets['Comprobación'];
    for (let i = 0; i < controles.length; i++) {
      const r = i + 5;
      wsControl[`C${r}`] = lineas.length
        ? formula(`SUMIF('Detalle conceptos'!B5:B${lineas.length + 4},A${r},'Detalle conceptos'!M5:M${lineas.length + 4})`, controles[i][2] as number)
        : { t: 'n', v: 0 };
      wsControl[`D${r}`] = formula(`Pagos!P${r}`, controles[i][3] as number);
      wsControl[`E${r}`] = formula(`Pagos!Q${r}`, controles[i][4] as number);
      wsControl[`F${r}`] = formula(`ROUND(C${r}-D${r}+E${r},2)`, controles[i][5] as number);
      wsControl[`G${r}`] = formula(`Pagos!E${r}`, controles[i][6] as number);
      wsControl[`H${r}`] = formula(`ROUND(F${r}-G${r},2)`, controles[i][7] as number);
      wsControl[`I${r}`] = { t: 's', f: `IF(H${r}=0,"Cuadra","Revisar")`, v: controles[i][8] };
    }
    this.formatoMoneda(wsControl, [2, 3, 4, 5, 6, 7], (r) => r > 3);
    // Orden de lectura: resultado, cobros, excepciones y respaldo.
    wb.SheetNames = ['Resumen', 'Pagos', 'Multas cobradas', 'Anuladas',
      'Detalle conceptos', 'Meses cancelados', 'Comprobación'];
    return wb;
  }

  /** Crea una hoja con título, encabezados, datos, fila de totales y autofiltro. */
  private agregarHoja(
    wb: XLSX.WorkBook,
    nombre: string,
    titulo: string,
    rango: string,
    head: string[],
    filas: any[][],
    totales: any[],
    colsMoneda: number[],
    colsFecha: number[],
    anchos: number[]
  ): void {
    const aoa = [[titulo], [rango], [this.descripcionFiltros()], head, ...filas, totales];
    const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
    const filaHead = 3;
    const ultimaFila = aoa.length - 1;
    this.formatoMoneda(ws, colsMoneda, (r) => r > filaHead);
    for (let r = filaHead + 1; r <= ultimaFila; r++) {
      for (const c of colsFecha) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (cell && cell.t === 'd') cell.z = 'dd/mm/yyyy';
      }
    }
    if (filas.length) {
      const estado = head.indexOf('Estado');
      for (const c of colsMoneda) {
        const celda = ws[XLSX.utils.encode_cell({ r: ultimaFila, c })];
        if (!celda || typeof celda.v !== 'number') continue;
        const col = XLSX.utils.encode_col(c);
        const rangoSuma = `${col}5:${col}${ultimaFila}`;
        celda.f = estado >= 0
          ? `SUMIF(${XLSX.utils.encode_col(estado)}5:${XLSX.utils.encode_col(estado)}${ultimaFila},"Pagada",${rangoSuma})`
          : `SUM(${rangoSuma})`;
      }
    }
    ws['!cols'] = anchos.map((wch) => ({ wch }));
    ws['!merges'] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: head.length - 1 } }));
    if (filas.length) {
      ws['!autofilter'] = {
        ref: XLSX.utils.encode_range({
          s: { r: filaHead, c: 0 },
          e: { r: filaHead + filas.length, c: head.length - 1 },
        }),
      };
    }
    XLSX.utils.book_append_sheet(wb, ws, nombre);
  }

  /** Aplica formato #,##0.00 a las celdas numéricas de las columnas indicadas. */
  private formatoMoneda(
    ws: XLSX.WorkSheet,
    cols: number[],
    aplicaFila: (r: number) => boolean
  ): void {
    const ref = ws['!ref'];
    if (!ref) return;
    const range = XLSX.utils.decode_range(ref);
    for (let r = range.s.r; r <= range.e.r; r++) {
      if (!aplicaFila(r)) continue;
      for (const c of cols) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (cell && cell.t === 'n') cell.z = FMT_MONEDA;
      }
    }
  }

  private descripcionFiltros(): string {
    const partes: string[] = [];
    if (this.formaPagoSel) partes.push(`Forma de pago: ${this.formaPagoSel}`);
    if (this.usuarioSel) partes.push(`Usuario: ${this.usuarioSel}`);
    if (this.searchText.trim()) partes.push(`Búsqueda: "${this.searchText.trim()}"`);
    return partes.length ? `Filtros aplicados: ${partes.join('. ')}` : 'Filtros: todas las formas de pago, todos los cajeros, sin búsqueda.';
  }
}
