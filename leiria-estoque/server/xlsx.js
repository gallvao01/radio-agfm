// Planilhas Excel (.xlsx) da Fazenda Leiria: cabeçalho com a marca, colunas formatadas,
// prontas para imprimir em A4 (cabeçalho repetido em cada página, numeração no rodapé)
// e para ler no celular (cabeçalho e primeira coluna fixos).
const ExcelJS = require('exceljs');

const BLUE = 'FF1A4F94';
const NAVY = 'FF0F3A70';
const BLUE_SOFT = 'FFE2ECF9';
const ZEBRA = 'FFF5F8FC';
const BORDER = 'FFD8E1EE';
const MUTED = 'FF5D6A7E';
const TEXT = 'FF13223A';
const FILLS = {
  warn: 'FFFFF3D6', danger: 'FFFBE3E1', ok: 'FFE1F1E7', muted: 'FFF0F2F5', entrada: 'FFE1F1E7', saida: 'FFF8E6DC',
};
const INKS = { warn: 'FF8A5A00', danger: 'FFB3261E', ok: 'FF2E7D4F', muted: 'FF66706A', entrada: 'FF2E7D4F', saida: 'FFB4532A' };
const FONT = 'Calibri';

const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = { style: 'thin', color: { argb: BORDER } };
const box = { top: thin, left: thin, bottom: thin, right: thin };

// Datas no Excel: guardamos o dia/hora "de parede" de Brasília, sem fuso, para aparecer igual ao app.
function excelDate(isoDay) {
  if (!isoDay) return null;
  const [y, m, d] = String(isoDay).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function excelDateTime(iso) {
  if (!iso) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute));
}
// Quantidades: inteiras sem casas; fracionadas com até 3 casas (sem vírgula sobrando).
const qtyFormat = (v) => (Number.isInteger(Number(v)) ? '#,##0' : '#,##0.0##');
// Texto sempre gravado como texto (no .xlsx um texto nunca é executado como fórmula).
const safeText = (v) => (v == null || v === '' ? null : String(v));

class Report {
  constructor({ generatedBy }) {
    this.wb = new ExcelJS.Workbook();
    this.wb.creator = 'Fazenda Leiria — Controle de estoque';
    this.wb.created = new Date();
    this.generatedBy = generatedBy;
    this.generatedAt = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
  }

  // columns: [{ header, key, width, type: 'text'|'qty'|'money'|'date'|'datetime'|'int', align, wrap }]
  // rows: objetos com as chaves; row._tone = 'warn'|'danger'|... pinta a linha; row._strike risca (cancelada).
  sheet(name, { title, subtitle, columns, rows, landscape = true, note, tabColor = BLUE, totals }) {
    const ws = this.wb.addWorksheet(name.slice(0, 31), {
      properties: { tabColor: { argb: tabColor }, defaultRowHeight: 18 },
      pageSetup: {
        paperSize: 9, // A4
        orientation: landscape ? 'landscape' : 'portrait',
        fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        horizontalCentered: true,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.25, footer: 0.3 },
        printTitlesRow: '5:5',
      },
      headerFooter: {
        oddFooter: `&L&8Fazenda Leiria — ${title.replace(/&/g, '&&')}&C&8Página &P de &N&R&8Gerado em ${this.generatedAt}`,
      },
      views: [{ state: 'frozen', xSplit: 1, ySplit: 5, showGridLines: false, zoomScale: 100 }],
    });
    const n = columns.length;
    ws.columns = columns.map((c) => ({ key: c.key, width: c.width || 14 }));

    // Faixa de título
    ws.mergeCells(1, 1, 1, n);
    const t = ws.getCell(1, 1);
    t.value = 'FAZENDA LEIRIA';
    t.font = { name: FONT, size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
    t.fill = solid(NAVY);
    t.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    ws.getRow(1).height = 30;

    ws.mergeCells(2, 1, 2, n);
    const s = ws.getCell(2, 1);
    s.value = title;
    s.font = { name: FONT, size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
    s.fill = solid(BLUE);
    s.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    ws.getRow(2).height = 22;

    ws.mergeCells(3, 1, 3, n);
    const g = ws.getCell(3, 1);
    g.value = [subtitle, `Gerado por ${this.generatedBy} em ${this.generatedAt}`].filter(Boolean).join('  ·  ');
    g.font = { name: FONT, size: 9, italic: true, color: { argb: MUTED } };
    g.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
    ws.getRow(3).height = 18;

    ws.mergeCells(4, 1, 4, n);
    if (note) {
      const nc = ws.getCell(4, 1);
      nc.value = note;
      nc.font = { name: FONT, size: 9, color: { argb: MUTED } };
      nc.alignment = { horizontal: 'left', indent: 1, wrapText: true };
      ws.getRow(4).height = 16;
    } else {
      ws.getRow(4).height = 6;
    }

    // Cabeçalho das colunas
    const head = ws.getRow(5);
    columns.forEach((c, i) => {
      const cell = head.getCell(i + 1);
      cell.value = c.header;
      cell.font = { name: FONT, size: 10, bold: true, color: { argb: NAVY } };
      cell.fill = solid(BLUE_SOFT);
      cell.border = { ...box, bottom: { style: 'medium', color: { argb: BLUE } } };
      cell.alignment = { vertical: 'middle', horizontal: ['qty', 'money', 'int'].includes(c.type) ? 'right' : (c.align || 'left'), wrapText: true };
    });
    head.height = 30;

    // Linhas
    rows.forEach((r, idx) => {
      const row = ws.addRow([]);
      columns.forEach((c, i) => {
        const cell = row.getCell(i + 1);
        let v = r[c.key];
        if (c.type === 'date') v = excelDate(v);
        else if (c.type === 'datetime') v = excelDateTime(v);
        else if (['qty', 'money', 'int'].includes(c.type)) v = v == null || v === '' ? null : Number(v);
        else v = safeText(v);
        cell.value = v;
        cell.font = { name: FONT, size: 10, color: { argb: TEXT }, bold: !!c.bold, strike: !!r._strike };
        cell.border = box;
        cell.alignment = {
          vertical: 'top',
          horizontal: ['qty', 'money', 'int'].includes(c.type) ? 'right' : (c.align || 'left'),
          wrapText: c.wrap !== false,
        };
        if (c.type === 'qty' && v != null) cell.numFmt = qtyFormat(v);
        if (c.type === 'int') cell.numFmt = '#,##0';
        if (c.type === 'money') cell.numFmt = '"R$" #,##0.00';
        if (c.type === 'date') cell.numFmt = 'dd/mm/yyyy';
        if (c.type === 'datetime') cell.numFmt = 'dd/mm/yyyy hh:mm';
        const tone = (c.toneKey && r[c.toneKey]) || null;
        if (tone) { cell.fill = solid(FILLS[tone]); cell.font = { ...cell.font, bold: true, color: { argb: INKS[tone] } }; }
        else if (r._tone) cell.fill = solid(FILLS[r._tone]);
        else if (idx % 2 === 1) cell.fill = solid(ZEBRA);
        if (r._strike) cell.font = { ...cell.font, color: { argb: INKS.muted } };
      });
    });

    if (!rows.length) {
      const row = ws.addRow([]);
      ws.mergeCells(row.number, 1, row.number, n);
      row.getCell(1).value = 'Nenhum registro encontrado.';
      row.getCell(1).font = { name: FONT, size: 10, italic: true, color: { argb: MUTED } };
    } else {
      ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + rows.length, column: n } };
    }

    // Linha de totais (opcional): { label, values: { key: number } }
    if (totals && rows.length) {
      const row = ws.addRow([]);
      columns.forEach((c, i) => {
        const cell = row.getCell(i + 1);
        cell.border = { ...box, top: { style: 'medium', color: { argb: BLUE } } };
        cell.fill = solid(BLUE_SOFT);
        cell.font = { name: FONT, size: 10, bold: true, color: { argb: NAVY } };
        if (i === 0) cell.value = totals.label;
        if (totals.values[c.key] != null) {
          cell.value = Number(totals.values[c.key]);
          cell.numFmt = c.type === 'money' ? '"R$" #,##0.00' : qtyFormat(totals.values[c.key]);
          cell.alignment = { horizontal: 'right' };
        }
      });
    }
    return ws;
  }

  // Bloco de indicadores (aba Resumo): pares rótulo/valor em cartões simples.
  summary(name, { title, subtitle, items, tables = [] }) {
    const ws = this.wb.addWorksheet(name, {
      properties: { tabColor: { argb: NAVY } },
      pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.25, footer: 0.3 } },
      headerFooter: { oddFooter: `&L&8Fazenda Leiria — ${title.replace(/&/g, '&&')}&C&8Página &P de &N&R&8Gerado em ${this.generatedAt}` },
      views: [{ showGridLines: false }],
    });
    ws.columns = [{ width: 34 }, { width: 18 }, { width: 14 }, { width: 18 }];
    ws.mergeCells('A1:D1');
    Object.assign(ws.getCell('A1'), { value: 'FAZENDA LEIRIA' });
    ws.getCell('A1').font = { name: FONT, size: 18, bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getCell('A1').fill = solid(NAVY);
    ws.getCell('A1').alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 34;
    ws.mergeCells('A2:D2');
    ws.getCell('A2').value = title;
    ws.getCell('A2').font = { name: FONT, size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getCell('A2').fill = solid(BLUE);
    ws.getCell('A2').alignment = { vertical: 'middle', indent: 1 };
    ws.getRow(2).height = 22;
    ws.mergeCells('A3:D3');
    ws.getCell('A3').value = [subtitle, `Gerado por ${this.generatedBy} em ${this.generatedAt}`].filter(Boolean).join('  ·  ');
    ws.getCell('A3').font = { name: FONT, size: 9, italic: true, color: { argb: MUTED } };
    ws.getCell('A3').alignment = { indent: 1, wrapText: true };
    ws.getRow(3).height = 18;

    let r = 5;
    for (const it of items) {
      ws.mergeCells(r, 2, r, 4);
      const l = ws.getCell(r, 1);
      const v = ws.getCell(r, 2);
      l.value = it.label;
      l.font = { name: FONT, size: 11, color: { argb: MUTED } };
      v.value = it.value == null ? '—' : it.value;
      v.font = { name: FONT, size: 14, bold: true, color: { argb: it.tone ? INKS[it.tone] : TEXT } };
      if (typeof it.value === 'number') v.numFmt = `${qtyFormat(it.value)}${it.unit ? ` "${it.unit}"` : ''}`;
      v.alignment = { horizontal: 'left' };
      [l, v].forEach((c) => { c.border = { bottom: thin }; c.fill = solid(it.tone ? FILLS[it.tone] : 'FFFFFFFF'); });
      ws.getRow(r).height = 24;
      r++;
    }
    for (const tb of tables) {
      r += 1;
      ws.mergeCells(r, 1, r, 4);
      ws.getCell(r, 1).value = tb.title;
      ws.getCell(r, 1).font = { name: FONT, size: 12, bold: true, color: { argb: NAVY } };
      ws.getRow(r).height = 22;
      r++;
      tb.columns.forEach((c, i) => {
        const cell = ws.getCell(r, i + 1);
        cell.value = c.header;
        cell.font = { name: FONT, size: 10, bold: true, color: { argb: NAVY } };
        cell.fill = solid(BLUE_SOFT);
        cell.border = box;
        cell.alignment = { horizontal: c.type === 'qty' ? 'right' : 'left', wrapText: true };
      });
      r++;
      if (!tb.rows.length) {
        ws.mergeCells(r, 1, r, 4);
        ws.getCell(r, 1).value = tb.empty || 'Nada a mostrar.';
        ws.getCell(r, 1).font = { name: FONT, size: 10, italic: true, color: { argb: MUTED } };
        r++;
      }
      for (const row of tb.rows) {
        tb.columns.forEach((c, i) => {
          const cell = ws.getCell(r, i + 1);
          const v = c.type === 'qty' ? Number(row[c.key]) : safeText(row[c.key]);
          cell.value = v;
          if (c.type === 'qty') { cell.numFmt = qtyFormat(v); cell.alignment = { horizontal: 'right' }; }
          cell.font = { name: FONT, size: 10, color: { argb: TEXT } };
          cell.border = box;
          if (row._tone) cell.fill = solid(FILLS[row._tone]);
        });
        r++;
      }
    }
    return ws;
  }

  async send(res, filename) {
    const buf = await this.wb.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(buf));
  }
}

module.exports = { Report, excelDate, excelDateTime };
