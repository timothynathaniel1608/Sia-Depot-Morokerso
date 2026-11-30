import pg from 'pg';

const { Pool } = pg;

let pool;
function getPool() {
  if (!pool) {
    const cleanConnStr = String(process.env.DATABASE_URL || '')
      .trim()
      .replace(/^["']|["']$/g, '');
    pool = new Pool({
      connectionString: cleanConnStr,
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000
    });
  }
  return pool;
}

const DEFAULT_COA = [
  { code: '101', name: 'Kas', normal: 'Debit', category: 'Aset Lancar' },
  { code: '102', name: 'Bank BCA Depot', normal: 'Debit', category: 'Aset Lancar' },
  { code: '103', name: 'Piutang Dagang', normal: 'Debit', category: 'Aset Lancar' },
  { code: '104', name: 'Persediaan Bahan Baku Makanan', normal: 'Debit', category: 'Aset Lancar' },
  { code: '105', name: 'Perlengkapan Kemasan & Dapur', normal: 'Debit', category: 'Aset Lancar' },
  { code: '121', name: 'Peralatan Dapur & Resto', normal: 'Debit', category: 'Aset Tetap' },
  { code: '122', name: 'Akumulasi Penyusutan Peralatan', normal: 'Kredit', category: 'Aset Tetap' },
  { code: '201', name: 'Utang Usaha Bahan Baku', normal: 'Kredit', category: 'Liabilitas' },
  { code: '202', name: 'Utang Gaji Karyawan', normal: 'Kredit', category: 'Liabilitas' },
  { code: '301', name: 'Modal Pemilik (H. Hendra)', normal: 'Kredit', category: 'Ekuitas' },
  { code: '302', name: 'Prive Pemilik', normal: 'Debit', category: 'Ekuitas' },
  { code: '303', name: 'Ikhtisar Laba/Rugi', normal: 'Kredit', category: 'Ekuitas' },
  { code: '401', name: 'Pendapatan Penjualan Makanan', normal: 'Kredit', category: 'Pendapatan' },
  { code: '402', name: 'Pendapatan Catering & Pesanan', normal: 'Kredit', category: 'Pendapatan' },
  { code: '501', name: 'Beban Bahan Baku & HPP', normal: 'Debit', category: 'Beban' },
  { code: '502', name: 'Beban Gaji Karyawan', normal: 'Debit', category: 'Beban' },
  { code: '503', name: 'Beban Perlengkapan Dapur', normal: 'Debit', category: 'Beban' },
  { code: '504', name: 'Beban Penyusutan Peralatan', normal: 'Debit', category: 'Beban' }
];

const ID_MONTH_MAP = {
  jan: '01', feb: '02', mar: '03', apr: '04', mei: '05', jun: '06',
  jul: '07', agu: '08', sep: '09', okt: '10', nov: '11', des: '12'
};

function parseFlexibleTimestamp(rawVal) {
  if (!rawVal) return new Date().toISOString();
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) return rawVal.toISOString();
  const str = String(rawVal).trim();
  const idMatch = str.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})(?:,\s*(\d{1,2}):(\d{2}))?/);
  if (idMatch) {
    const dd = idMatch[1].padStart(2, '0');
    const mm = ID_MONTH_MAP[idMatch[2].toLowerCase()] || '11';
    const yyyy = idMatch[3];
    const hh = (idMatch[4] || '00').padStart(2, '0');
    const min = (idMatch[5] || '00').padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${min}:00+07:00`;
  }
  const parsed = Date.parse(str);
  return Number.isNaN(parsed) ? new Date().toISOString() : new Date(parsed).toISOString();
}
// Konversi nilai otomatis sesuai tipe data & batas panjang kolom di PostgreSQL (mencegah error smallint/varchar/timestamp)
function coerceColumnValue(tableName, colName, rawVal, colsSet) {
  if (rawVal === undefined) return undefined;
  const dataType = colsSet?._types?.[tableName]?.[colName] || '';
  const maxLen = colsSet?._meta?.[tableName]?.[colName]?.maxLength || null;

  if (dataType === 'smallint' || dataType === 'integer' || dataType === 'bigint') {
    if (rawVal === null) return null;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      const intVal = Math.trunc(rawVal);
      return dataType === 'smallint' && Math.abs(intVal) > 32767 ? ((Math.abs(intVal) % 30000) || 1) : intVal;
    }
    const strVal = String(rawVal).trim();
    if (!strVal || strVal.toUpperCase() === 'DEFAULT') return 1;
    const digitsOnly = strVal.replace(/\D/g, '');
    const parsed = digitsOnly ? parseInt(digitsOnly, 10) : 1;
    if (!Number.isFinite(parsed) || parsed <= 0) return 1;
    return dataType === 'smallint' && parsed > 32767 ? ((parsed % 30000) || 1) : parsed;
  }

  if (dataType === 'numeric' || dataType === 'decimal' || dataType === 'real' || dataType === 'double precision') {
    if (rawVal === null) return null;
    return Number(rawVal) || 0;
  }

  if (dataType === 'boolean') {
    return Boolean(rawVal);
  }

  if (dataType.includes('timestamp')) {
    return parseFlexibleTimestamp(rawVal);
  }

  if (dataType === 'date') {
    if (!rawVal) return '2026-11-26';
    return String(rawVal).slice(0, 10);
  }

  if (typeof rawVal === 'string' && maxLen && rawVal.length > maxLen) {
    return rawVal.slice(0, maxLen);
  }

  return rawVal;
}

// Lengkapi otomatis kolom NOT NULL tanpa default di Neon agar INSERT tidak pernah gagal
function fillMissingNotNullColumns(tableName, rowObj, colsSet, rowIndex = 1) {
  const result = { ...rowObj };
  const metaMap = colsSet?._meta?.[tableName] || {};
  for (const colName of colsSet) {
    const meta = metaMap[colName];
    if (!meta || meta.isNullable || meta.hasDefault) continue;
    if (result[colName] !== undefined && result[colName] !== null) continue;

    const dt = meta.dataType || '';
    if (dt === 'smallint' || dt === 'integer' || dt === 'bigint') {
      result[colName] = rowIndex;
    } else if (dt === 'numeric' || dt === 'decimal' || dt === 'real' || dt === 'double precision') {
      result[colName] = 0;
    } else if (dt === 'boolean') {
      result[colName] = false;
    } else if (dt.includes('timestamp')) {
      result[colName] = new Date().toISOString();
    } else if (dt === 'date') {
      result[colName] = '2026-11-26';
    } else if (colName.includes('time') || colName.endsWith('_at')) {
      result[colName] = new Date().toISOString();
    } else {
      result[colName] = '-';
    }
  }
  return result;
}

// Helper Upsert Dinamis: menyesuaikan kolom & tipe data di Neon tanpa error constraint
async function upsertDynamicRow(db, tableName, colsSet, pkCandidates, candidateData) {
  if (!colsSet || colsSet.size === 0) return;
  const pkCol = pkCandidates.find(c => colsSet.has(c) && candidateData[c] !== undefined && candidateData[c] !== null);
  if (!pkCol) return;

  const preparedData = fillMissingNotNullColumns(tableName, candidateData, colsSet, 1);
  const validCols = Object.keys(preparedData).filter(
    k => colsSet.has(k) && preparedData[k] !== undefined
  );
  if (validCols.length === 0) return;

  const coercedData = {};
  for (const col of validCols) {
    coercedData[col] = coerceColumnValue(tableName, col, preparedData[col], colsSet);
  }

  const pkVal = coercedData[pkCol];
  const updateCols = validCols.filter(c => c !== pkCol);

  if (updateCols.length > 0) {
    const setClause = updateCols.map((c, idx) => `${c} = $${idx + 2}`).join(', ');
    const updateVals = [pkVal, ...updateCols.map(c => coercedData[c])];
    const updRes = await db.query(
      `UPDATE ${tableName} SET ${setClause} WHERE ${pkCol} = $1`,
      updateVals
    );
    if (updRes.rowCount > 0) return;
  } else {
    const chk = await db.query(`SELECT 1 FROM ${tableName} WHERE ${pkCol} = $1 LIMIT 1`, [pkVal]);
    if (chk.rowCount > 0) return;
  }

  const placeholders = validCols.map((_, idx) => `$${idx + 1}`).join(', ');
  const insertVals = validCols.map(c => coercedData[c]);
  await db.query(
    `INSERT INTO ${tableName} (${validCols.join(', ')}) VALUES (${placeholders})`,
    insertVals
  );
}

// Pastikan seluruh 16 tabel inti SIA tersedia otomatis di Neon PostgreSQL
async function ensureAllNeonTables(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS accounting_periods (
      period_id VARCHAR(20) PRIMARY KEY,
      period_name VARCHAR(100) NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      is_closed BOOLEAN DEFAULT FALSE,
      closed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS accounts (
      account_code VARCHAR(10) PRIMARY KEY,
      account_name VARCHAR(120) NOT NULL,
      normal_balance VARCHAR(10) NOT NULL,
      category VARCHAR(50) NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(60) PRIMARY KEY,
      setting_value TEXT NOT NULL,
      description TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS menu_items (
      menu_id VARCHAR(10) PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      category VARCHAR(40) NOT NULL,
      emoji VARCHAR(16),
      price NUMERIC(15, 2) NOT NULL DEFAULT 0,
      hpp NUMERIC(15, 2) NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 30,
      status VARCHAR(20) NOT NULL DEFAULT 'Tersedia',
      description TEXT,
      updated_by VARCHAR(100),
      updated_at VARCHAR(50)
    );

    CREATE TABLE IF NOT EXISTS menu_audit_logs (
      log_id SERIAL PRIMARY KEY,
      logged_at VARCHAR(50),
      actor VARCHAR(100),
      action VARCHAR(20),
      target VARCHAR(150),
      detail TEXT
    );

    CREATE TABLE IF NOT EXISTS price_history_logs (
      price_log_id VARCHAR(20) PRIMARY KEY,
      logged_at VARCHAR(50),
      menu_id VARCHAR(10),
      menu_name VARCHAR(120),
      change_type VARCHAR(20),
      old_price NUMERIC(15, 2) DEFAULT 0,
      new_price NUMERIC(15, 2) DEFAULT 0,
      old_hpp NUMERIC(15, 2) DEFAULT 0,
      new_hpp NUMERIC(15, 2) DEFAULT 0,
      actor VARCHAR(100),
      reason TEXT
    );

    CREATE TABLE IF NOT EXISTS job_positions (
      position_id VARCHAR(20) PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      division VARCHAR(80) NOT NULL,
      base_salary NUMERIC(15, 2) NOT NULL DEFAULT 0,
      allowance NUMERIC(15, 2) NOT NULL DEFAULT 0,
      description TEXT
    );

    CREATE TABLE IF NOT EXISTS employees (
      employee_id VARCHAR(20) PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      role VARCHAR(80) NOT NULL,
      employment_type VARCHAR(30) NOT NULL DEFAULT 'Tetap',
      status VARCHAR(20) NOT NULL DEFAULT 'Aktif',
      join_date DATE,
      contact VARCHAR(120),
      base_salary NUMERIC(15, 2) NOT NULL DEFAULT 0,
      allowance NUMERIC(15, 2) NOT NULL DEFAULT 0,
      deduction NUMERIC(15, 2) NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS attendance_monthly (
      attendance_id VARCHAR(40) PRIMARY KEY,
      period_id VARCHAR(20) NOT NULL,
      employee_id VARCHAR(20) NOT NULL,
      employee_name VARCHAR(120),
      working_days INTEGER NOT NULL DEFAULT 26,
      present_days INTEGER NOT NULL DEFAULT 26,
      leave_days INTEGER NOT NULL DEFAULT 0,
      absent_days INTEGER NOT NULL DEFAULT 0,
      overtime_hours INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payroll_details (
      payroll_id VARCHAR(40) PRIMARY KEY,
      period_id VARCHAR(20) NOT NULL,
      employee_id VARCHAR(20) NOT NULL,
      employee_name VARCHAR(120),
      role VARCHAR(80),
      base_salary NUMERIC(15, 2) DEFAULT 0,
      allowance NUMERIC(15, 2) DEFAULT 0,
      overtime_pay NUMERIC(15, 2) DEFAULT 0,
      fixed_deduction NUMERIC(15, 2) DEFAULT 0,
      absence_deduction NUMERIC(15, 2) DEFAULT 0,
      net_salary NUMERIC(15, 2) DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS customers (
      customer_name VARCHAR(150) PRIMARY KEY,
      credit_limit NUMERIC(15, 2) NOT NULL DEFAULT 3500000,
      receivable_used NUMERIC(15, 2) NOT NULL DEFAULT 0,
      credit_remaining NUMERIC(15, 2) NOT NULL DEFAULT 3500000,
      status VARCHAR(30) NOT NULL DEFAULT 'Aman'
    );

    CREATE TABLE IF NOT EXISTS sales_invoices (
      invoice_id VARCHAR(30) PRIMARY KEY,
      invoice_date DATE NOT NULL,
      customer_name VARCHAR(150) NOT NULL,
      payment_type VARCHAR(20) NOT NULL,
      account_name VARCHAR(80) NOT NULL,
      total_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
      paid_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
      remaining_amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
      status VARCHAR(30) NOT NULL,
      due_date DATE,
      items_summary TEXT,
      recorded_by VARCHAR(100)
    );

    CREATE TABLE IF NOT EXISTS cash_receipts (
      receipt_id VARCHAR(30) PRIMARY KEY,
      receipt_date DATE NOT NULL,
      invoice_id VARCHAR(30) NOT NULL,
      customer_name VARCHAR(150) NOT NULL,
      payment_method VARCHAR(50) NOT NULL,
      account_name VARCHAR(80) NOT NULL,
      amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
      note TEXT,
      recorded_by VARCHAR(100)
    );

    CREATE TABLE IF NOT EXISTS journal_entries (
      entry_id VARCHAR(30) PRIMARY KEY,
      entry_date DATE NOT NULL,
      ref_no VARCHAR(50),
      description TEXT NOT NULL,
      entry_type VARCHAR(30) NOT NULL DEFAULT 'Umum'
    );

    CREATE TABLE IF NOT EXISTS journal_lines (
      line_id SERIAL PRIMARY KEY,
      entry_id VARCHAR(30) NOT NULL,
      account_code VARCHAR(10),
      account_name VARCHAR(120) NOT NULL,
      debit NUMERIC(15, 2) NOT NULL DEFAULT 0,
      credit NUMERIC(15, 2) NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sia_app_state (
      id TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

// Rekonstruksi & gabungkan data tabel relasional Neon ke objek state agar edit langsung di SQL ikut tersinkron otomatis
async function buildReconciledStateFromNeon(db, schemaMap) {
  const safeSelect = async (sql, params = []) => {
    try {
      return await db.query(sql, params);
    } catch (_) {
      return { rows: [] };
    }
  };

  const stateRes = await safeSelect(`SELECT payload, updated_at FROM sia_app_state WHERE id = 'main' LIMIT 1`);
  const baseState = stateRes.rows[0]?.payload || null;
  const updatedAt = stateRes.rows[0]?.updated_at || null;

  const menuPk = schemaMap.menu_items
    ? ['menu_id', 'id'].find(c => schemaMap.menu_items.has(c))
    : null;
  const menuRes = schemaMap.menu_items
    ? await safeSelect(`SELECT * FROM menu_items${menuPk ? ` ORDER BY ${menuPk} ASC` : ''}`)
    : { rows: [] };
  const mappedMenus = menuRes.rows.map(m => ({
    id: m.menu_id || m.id,
    name: m.name,
    category: m.category || 'Makanan Utama',
    emoji: m.emoji || '🍲',
    price: Number(m.price) || 0,
    hpp: Number(m.hpp) || 0,
    stock: Number(m.stock ?? 30),
    status: m.status || 'Tersedia',
    desc: m.description || m.desc || '',
    updatedBy: m.updated_by || 'Neon SQL',
    updatedAt: m.updated_at || ''
  }));

  if (!baseState && mappedMenus.length === 0) {
    return { state: null, updatedAt: null, menuItems: [] };
  }

  const mergedState = baseState ? { ...baseState } : {};

  // Sinkronkan accounting_periods
  if (schemaMap.accounting_periods) {
    const perPk = ['period_id', 'id'].find(c => schemaMap.accounting_periods.has(c));
    if (perPk) {
      const perRes = await safeSelect(`SELECT * FROM accounting_periods WHERE ${perPk}::text = '2026-11' LIMIT 1`);
      if (perRes.rows.length > 0 && perRes.rows[0].is_closed !== undefined) {
        mergedState.isClosed = Boolean(perRes.rows[0].is_closed);
      }
    }
  }

  // Sinkronkan app_settings
  if (schemaMap.app_settings) {
    const setRes = await safeSelect(`SELECT * FROM app_settings`);
    if (setRes.rows.length > 0) {
      const pol = { ...(mergedState.payrollPolicy || { overtimeRatePerHour: 20000, leaveDeductionPerDay: 50000, absentDeductionPerDay: 100000 }) };
      setRes.rows.forEach(s => {
        const k = s.setting_key || s.key;
        const v = s.setting_value ?? s.value;
        if (k === 'default_credit_limit' && v !== undefined) mergedState.defaultCreditLimit = Number(v) || 3500000;
        if (k === 'overtime_rate_per_hour' && v !== undefined) pol.overtimeRatePerHour = Number(v) || 20000;
        if (k === 'leave_deduction_per_day' && v !== undefined) pol.leaveDeductionPerDay = Number(v) || 50000;
        if (k === 'absent_deduction_per_day' && v !== undefined) pol.absentDeductionPerDay = Number(v) || 100000;
        if (k === 'period_is_closed' && v !== undefined) mergedState.isClosed = String(v).toLowerCase() === 'true';
      });
      mergedState.payrollPolicy = pol;
    }
  }

  // Sinkronkan menu_items jika ada di tabel relasional (termasuk tambahan/edit/hapus menu lewat SQL Editor)
  if (mappedMenus.length > 0) {
    mergedState.menuItems = mappedMenus;
  }

  // Sinkronkan price_history_logs
  if (schemaMap.price_history_logs) {
    const prcPk = ['price_log_id', 'log_id', 'id'].find(c => schemaMap.price_history_logs.has(c));
    const prcRes = await safeSelect(`SELECT * FROM price_history_logs${prcPk ? ` ORDER BY ${prcPk} DESC` : ''}`);
    if (prcRes.rows.length > 0) {
      mergedState.priceHistoryLogs = prcRes.rows.map(p => ({
        id: p.price_log_id || p.log_id || p.id,
        date: p.logged_at || p.log_time || p.changed_at || '',
        menuId: p.menu_id || '',
        menuName: p.menu_name || '',
        changeType: p.change_type || 'UPDATE',
        oldPrice: Number(p.old_price) || 0,
        newPrice: Number(p.new_price) || 0,
        oldHpp: Number(p.old_hpp) || 0,
        newHpp: Number(p.new_hpp) || 0,
        actor: p.actor || p.changed_by || 'Neon SQL',
        reason: p.reason || ''
      }));
    }
  }

  // Sinkronkan job_positions jika ada di tabel relasional
  if (schemaMap.job_positions) {
    const posPk = ['position_id', 'id'].find(c => schemaMap.job_positions.has(c));
    const posRes = await safeSelect(`SELECT * FROM job_positions${posPk ? ` ORDER BY ${posPk} ASC` : ''}`);
    if (posRes.rows.length > 0) {
      mergedState.jobPositions = posRes.rows.map(p => ({
        id: p.position_id || p.id,
        name: p.name || p.title,
        division: p.division || 'Operasional Depot',
        baseSalary: Number(p.base_salary) || 0,
        allowance: Number(p.allowance) || 0,
        desc: p.description || ''
      }));
    }
  }

  // Sinkronkan employees + attendance_monthly jika ada di tabel relasional
  if (schemaMap.employees) {
    const empPk = ['employee_id', 'emp_id', 'id'].find(c => schemaMap.employees.has(c));
    const empRes = await safeSelect(`SELECT * FROM employees${empPk ? ` ORDER BY ${empPk} ASC` : ''}`);
    if (empRes.rows.length > 0) {
      const attMap = {};
      if (schemaMap.attendance_monthly) {
        const hasPeriodCol = schemaMap.attendance_monthly.has('period_id');
        const attRes = await safeSelect(
          `SELECT * FROM attendance_monthly${hasPeriodCol ? ` WHERE period_id::text = '2026-11'` : ''}`
        );
        attRes.rows.forEach(a => {
          if (a.employee_id) attMap[a.employee_id] = a;
        });
      }
      mergedState.employees = empRes.rows.map(e => {
        const eid = e.employee_id || e.emp_id || e.id;
        const att = attMap[eid] || {};
        const leaveDays = Number(att.leave_days ?? 0);
        const absentDays = Number(att.absent_days ?? 0);
        const matchedPos = (mergedState.jobPositions || []).find(p => p.id === e.position_id);
        return {
          id: eid,
          name: e.name,
          role: e.role || e.position || matchedPos?.name || 'Kasir',
          employmentType: e.employment_type || 'Tetap',
          status: e.status || 'Aktif',
          joinDate: e.join_date ? String(e.join_date).slice(0, 10) : '2026-01-01',
          contact: e.contact || '',
          baseSalary: Number(e.base_salary) || 0,
          allowance: Number(e.allowance) || 0,
          deduction: Number(e.deduction) || 0,
          presentDays: Math.max(0, 26 - leaveDays - absentDays),
          leaveDays,
          absentDays,
          overtimeHours: Number(att.overtime_hours ?? 0)
        };
      });
    }
  }

  // Sinkronkan customers (limit piutang)
  if (schemaMap.customers) {
    const custRes = await safeSelect(`SELECT * FROM customers`);
    if (custRes.rows.length > 0) {
      const limits = { ...(mergedState.customerCreditLimits || {}) };
      custRes.rows.forEach(c => {
        const cname = c.customer_name || c.name;
        if (cname) limits[cname] = Number(c.credit_limit) || 3500000;
      });
      mergedState.customerCreditLimits = limits;
    }
  }

  // Sinkronkan sales_invoices
  if (schemaMap.sales_invoices) {
    const invPk = ['invoice_id', 'id'].find(c => schemaMap.sales_invoices.has(c));
    const invRes = await safeSelect(`SELECT * FROM sales_invoices${invPk ? ` ORDER BY ${invPk} ASC` : ''}`);
    if (invRes.rows.length > 0) {
      mergedState.salesInvoices = invRes.rows.map(inv => ({
        id: inv.invoice_id || inv.id,
        date: inv.invoice_date ? String(inv.invoice_date).slice(0, 10) : '2026-11-01',
        customer: inv.customer_name,
        type: inv.payment_type,
        account: inv.account_name,
        total: Number(inv.total_amount) || 0,
        paid: Number(inv.paid_amount) || 0,
        status: inv.status,
        dueDate: inv.due_date ? String(inv.due_date).slice(0, 10) : '',
        itemsSummary: inv.items_summary || '',
        recordedBy: inv.recorded_by || ''
      }));
    }
  }

  // Sinkronkan cash_receipts
  if (schemaMap.cash_receipts) {
    const bkmPk = ['receipt_id', 'bkm_id', 'id'].find(c => schemaMap.cash_receipts.has(c));
    const bkmRes = await safeSelect(`SELECT * FROM cash_receipts${bkmPk ? ` ORDER BY ${bkmPk} ASC` : ''}`);
    if (bkmRes.rows.length > 0) {
      mergedState.cashReceipts = bkmRes.rows.map(r => ({
        id: r.receipt_id || r.bkm_id || r.id,
        date: r.receipt_date ? String(r.receipt_date).slice(0, 10) : '2026-11-01',
        invoiceId: r.invoice_id,
        customer: r.customer_name || r.customer,
        method: r.payment_method || r.method,
        account: r.account_name || r.account,
        amount: Number(r.amount) || 0,
        note: r.note || '',
        recordedBy: r.recorded_by || ''
      }));
    }
  }

  // Sinkronkan journal_entries & journal_lines
  if (schemaMap.journal_entries && schemaMap.journal_lines) {
    const jeDateCol = ['entry_date', 'journal_date', 'date'].find(c => schemaMap.journal_entries.has(c));
    const jePkCol = ['entry_id', 'journal_id', 'id'].find(c => schemaMap.journal_entries.has(c));
    const jlOrderCol = ['line_id', 'id'].find(c => schemaMap.journal_lines.has(c));
    const jeOrderParts = [jeDateCol, jePkCol].filter(Boolean).map(c => `${c} ASC`);

    const jeRes = await safeSelect(
      `SELECT * FROM journal_entries${jeOrderParts.length > 0 ? ` ORDER BY ${jeOrderParts.join(', ')}` : ''}`
    );
    const jlRes = await safeSelect(
      `SELECT * FROM journal_lines${jlOrderCol ? ` ORDER BY ${jlOrderCol} ASC` : ''}`
    );
    if (jeRes.rows.length > 0) {
      const linesByEntry = {};
      jlRes.rows.forEach(l => {
        const eid = l.entry_id || l.journal_id;
        if (!linesByEntry[eid]) linesByEntry[eid] = [];
        const fullAcc = l.account || `${l.account_code || ''} ${l.account_name || ''}`.trim();
        linesByEntry[eid].push({
          account: fullAcc,
          debit: Number(l.debit) || 0,
          credit: Number(l.credit) || 0
        });
      });
      mergedState.journalEntries = jeRes.rows.map(j => {
        const eid = j.entry_id || j.journal_id || j.id;
        return {
          id: eid,
          date: j.entry_date ? String(j.entry_date).slice(0, 10) : '2026-11-01',
          ref: j.ref_no || j.reference || j.ref || '',
          description: j.description || j.memo || '',
          type: j.entry_type || j.journal_type || j.type || 'Umum',
          lines: linesByEntry[eid] || []
        };
      });
    }
  }

  // Jaga agar snapshot JSONB sia_app_state tetap konsisten jika ada edit langsung lewat SQL Editor
  if (baseState && JSON.stringify(baseState) !== JSON.stringify(mergedState)) {
    await safeSelect(
      `UPDATE sia_app_state SET payload = $1::jsonb, updated_at = NOW() WHERE id = 'main'`,
      [JSON.stringify(mergedState)]
    );
  }

  return { state: mergedState, updatedAt, menuItems: mappedMenus };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ ok: false, error: 'DATABASE_URL belum diisi di Environment Variables.' });
  }

  const db = getPool();

  try {
    // Otomatis buat seluruh 16 tabel jika belum ada
    await ensureAllNeonTables(db);

    // Ambil daftar kolom, tipe data, batas panjang, dan status NOT NULL seluruh tabel di schema public
    const colsRes = await db.query(`
      SELECT table_name, column_name, data_type, is_nullable, column_default, character_maximum_length
      FROM information_schema.columns
      WHERE table_schema = 'public'
    `);
    const schemaMap = {};
    const typesMap = {};
    const metaMap = {};
    colsRes.rows.forEach(r => {
      if (!schemaMap[r.table_name]) {
        schemaMap[r.table_name] = new Set();
        schemaMap[r.table_name]._types = typesMap;
        schemaMap[r.table_name]._meta = metaMap;
      }
      schemaMap[r.table_name].add(r.column_name);
      if (!typesMap[r.table_name]) typesMap[r.table_name] = {};
      typesMap[r.table_name][r.column_name] = r.data_type;
      if (!metaMap[r.table_name]) metaMap[r.table_name] = {};
      metaMap[r.table_name][r.column_name] = {
        dataType: r.data_type,
        isNullable: r.is_nullable === 'YES',
        hasDefault: r.column_default !== null,
        maxLength: r.character_maximum_length ? Number(r.character_maximum_length) : null
      };
    });

    if (req.method === 'GET') {
      const reconciled = await buildReconciledStateFromNeon(db, schemaMap);
      return res.status(200).json({
        ok: true,
        state: reconciled.state,
        updatedAt: reconciled.updatedAt,
        tablesDetected: Object.keys(schemaMap).sort(),
        menuItems: reconciled.menuItems
      });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const state = body.state || body;

      const menuItems = state.menuItems || body.menuItems || [];
      const menuAuditLogs = state.menuAuditLogs || [];
      const priceHistoryLogs = state.priceHistoryLogs || [];
      const jobPositions = state.jobPositions || body.jobPositions || [];
      const employees = state.employees || body.employees || [];
      const payrollPolicy = state.payrollPolicy || { overtimeRatePerHour: 20000, leaveDeductionPerDay: 50000, absentDeductionPerDay: 100000 };
      const customerCreditLimits = state.customerCreditLimits || {};
      const defaultCreditLimit = Number(state.defaultCreditLimit || 3500000);
      const salesInvoices = state.salesInvoices || body.salesInvoices || [];
      const cashReceipts = state.cashReceipts || body.cashReceipts || [];
      const journalEntries = state.journalEntries || body.journalEntries || [];
      const isClosed = Boolean(state.isClosed);

      const syncedCounts = {};
      const syncWarnings = [];
      const client = await db.connect();

      const runTableStep = async (stepName, fn) => {
        const sp = `sp_${stepName.replace(/[^a-zA-Z0-9_]/g, '_')}`;
        await client.query(`SAVEPOINT ${sp}`);
        try {
          await fn();
          await client.query(`RELEASE SAVEPOINT ${sp}`);
        } catch (stepErr) {
          await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          syncWarnings.push({ table: stepName, message: stepErr.message });
        }
      };

      try {
        await client.query('BEGIN');

        // 1. accounting_periods
        if (schemaMap.accounting_periods) {
          await runTableStep('accounting_periods', async () => {
            await upsertDynamicRow(client, 'accounting_periods', schemaMap.accounting_periods, ['period_id', 'id'], {
              period_id: '2026-11',
              id: '2026-11',
              period_name: 'November 2026',
              name: 'November 2026',
              start_date: '2026-11-01',
              end_date: '2026-11-30',
              is_closed: isClosed,
              closed_at: isClosed ? new Date().toISOString() : null
            });
            syncedCounts.accounting_periods = 1;
          });
        }

        // 2. accounts (18 COA)
        if (schemaMap.accounts) {
          await runTableStep('accounts', async () => {
            for (const coa of DEFAULT_COA) {
              await upsertDynamicRow(client, 'accounts', schemaMap.accounts, ['account_code', 'code', 'id'], {
                account_code: coa.code,
                code: coa.code,
                id: coa.code,
                account_name: coa.name,
                name: coa.name,
                normal_balance: coa.normal,
                normal: coa.normal,
                category: coa.category
              });
            }
            syncedCounts.accounts = DEFAULT_COA.length;
          });
        }

        // 3. app_settings
        if (schemaMap.app_settings) {
          await runTableStep('app_settings', async () => {
            const settingsList = [
              { key: 'default_credit_limit', val: String(defaultCreditLimit), desc: 'Limit piutang default pelanggan baru' },
              { key: 'overtime_rate_per_hour', val: String(payrollPolicy.overtimeRatePerHour), desc: 'Tarif lembur per jam karyawan' },
              { key: 'leave_deduction_per_day', val: String(payrollPolicy.leaveDeductionPerDay), desc: 'Potongan izin/sakit per hari' },
              { key: 'absent_deduction_per_day', val: String(payrollPolicy.absentDeductionPerDay), desc: 'Potongan alpa/mangkir per hari' },
              { key: 'period_is_closed', val: String(isClosed), desc: 'Status tutup buku periode November 2026' }
            ];
            for (const st of settingsList) {
              await upsertDynamicRow(client, 'app_settings', schemaMap.app_settings, ['setting_key', 'key', 'id'], {
                setting_key: st.key,
                key: st.key,
                id: st.key,
                setting_value: st.val,
                value: st.val,
                description: st.desc,
                updated_at: new Date().toISOString()
              });
            }
            syncedCounts.app_settings = settingsList.length;
          });
        }

        // 3b. payroll_policy (opsional jika tabel tersedia)
        if (schemaMap.payroll_policy) {
          await runTableStep('payroll_policy', async () => {
            await upsertDynamicRow(client, 'payroll_policy', schemaMap.payroll_policy, ['policy_id', 'id', 'period_id'], {
              policy_id: 1,
              id: 1,
              period_id: '2026-11',
              overtime_rate_per_hour: Number(payrollPolicy.overtimeRatePerHour) || 20000,
              overtime_rate: Number(payrollPolicy.overtimeRatePerHour) || 20000,
              leave_deduction_per_day: Number(payrollPolicy.leaveDeductionPerDay) || 50000,
              leave_deduction: Number(payrollPolicy.leaveDeductionPerDay) || 50000,
              absent_deduction_per_day: Number(payrollPolicy.absentDeductionPerDay) || 100000,
              absent_deduction: Number(payrollPolicy.absentDeductionPerDay) || 100000
            });
            syncedCounts.payroll_policy = 1;
          });
        }

        // 4. menu_items (Upsert seluruh menu & hapus menu yang sudah dihapus di UI)
        if (schemaMap.menu_items && Array.isArray(menuItems)) {
          await runTableStep('menu_items', async () => {
            const activeMenuIds = [];
            for (const m of menuItems) {
              activeMenuIds.push(String(m.id));
              await upsertDynamicRow(client, 'menu_items', schemaMap.menu_items, ['menu_id', 'id'], {
                menu_id: m.id,
                id: m.id,
                name: m.name,
                category: m.category || 'Makanan Utama',
                emoji: m.emoji || '🍲',
                price: Number(m.price) || 0,
                hpp: Number(m.hpp) || 0,
                stock: Number(m.stock ?? 30),
                status: m.status || 'Tersedia',
                description: m.desc || '',
                updated_by: m.updatedBy || 'Sistem',
                updated_at: m.updatedAt || new Date().toISOString()
              });
            }
            const menuPk = schemaMap.menu_items.has('menu_id') ? 'menu_id' : 'id';
            if (activeMenuIds.length > 0) {
              await client.query(`DELETE FROM menu_items WHERE NOT (${menuPk}::text = ANY($1::text[]))`, [activeMenuIds]);
            } else {
              await client.query(`DELETE FROM menu_items`);
            }
            syncedCounts.menu_items = activeMenuIds.length;
          });
        }

        const activeMenuIdSet = new Set((menuItems || []).map(m => String(m.id)));

        // 5. menu_audit_logs
        if (schemaMap.menu_audit_logs && Array.isArray(menuAuditLogs)) {
          await runTableStep('menu_audit_logs', async () => {
            await client.query(`DELETE FROM menu_audit_logs`);
            for (let idx = 0; idx < menuAuditLogs.length; idx++) {
              const log = menuAuditLogs[idx];
              const timeVal = log.time || new Date().toISOString();
              const candidateLog = fillMissingNotNullColumns('menu_audit_logs', {
                log_time: timeVal,
                logged_at: timeVal,
                created_at: timeVal,
                actor: log.actor || 'Sistem',
                user_name: log.actor || 'Sistem',
                action: log.action || 'UPDATE',
                target: log.target || '-',
                detail: log.detail || '',
                description: log.detail || ''
              }, schemaMap.menu_audit_logs, idx + 1);

              const cols = Object.keys(candidateLog).filter(
                k => schemaMap.menu_audit_logs.has(k) && candidateLog[k] !== undefined
              );
              if (cols.length > 0) {
                const vals = cols.map(c => coerceColumnValue('menu_audit_logs', c, candidateLog[c], schemaMap.menu_audit_logs));
                const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
                await client.query(`INSERT INTO menu_audit_logs (${cols.join(', ')}) VALUES (${ph})`, vals);
              }
            }
            syncedCounts.menu_audit_logs = menuAuditLogs.length;
          });
        }

        // 6. price_history_logs
        if (schemaMap.price_history_logs && Array.isArray(priceHistoryLogs)) {
          await runTableStep('price_history_logs', async () => {
            for (const p of priceHistoryLogs) {
              const dateVal = p.date || new Date().toISOString();
              const validMenuId = p.menuId && activeMenuIdSet.has(String(p.menuId)) ? String(p.menuId) : null;
              await upsertDynamicRow(client, 'price_history_logs', schemaMap.price_history_logs, ['price_log_id', 'log_id', 'id'], {
                price_log_id: p.id,
                log_id: p.id,
                id: p.id,
                logged_at: dateVal,
                log_time: dateVal,
                changed_at: dateVal,
                created_at: dateVal,
                menu_id: validMenuId,
                menu_name: p.menuName || '',
                change_type: p.changeType || 'UPDATE',
                old_price: Number(p.oldPrice) || 0,
                new_price: Number(p.newPrice) || 0,
                old_hpp: Number(p.oldHpp) || 0,
                new_hpp: Number(p.newHpp) || 0,
                actor: p.actor || 'Sistem',
                changed_by: p.actor || 'Sistem',
                reason: p.reason || ''
              });
            }
            syncedCounts.price_history_logs = priceHistoryLogs.length;
          });
        }

        // 7. job_positions (wajib di-upsert sebelum employees agar foreign key position_id selalu valid)
        const effectivePositions = Array.isArray(jobPositions) && jobPositions.length > 0
          ? jobPositions
          : [{ id: 'JAB-01', name: 'Manajer', division: 'Manajemen & Akuntansi', baseSalary: 3500000, allowance: 600000, desc: 'Jabatan default' }];

        if (schemaMap.job_positions) {
          await runTableStep('job_positions', async () => {
            for (const pos of effectivePositions) {
              await upsertDynamicRow(client, 'job_positions', schemaMap.job_positions, ['position_id', 'id'], {
                position_id: pos.id,
                id: pos.id,
                name: pos.name,
                title: pos.name,
                division: pos.division,
                base_salary: Number(pos.baseSalary) || 0,
                allowance: Number(pos.allowance) || 0,
                description: pos.desc || ''
              });
            }
            syncedCounts.job_positions = effectivePositions.length;
          });
        }

        // 8, 9, 10. employees, attendance_monthly & payroll_details
        if (Array.isArray(employees)) {
          await runTableStep('employees_sdm', async () => {
            const activeEmpIds = [];
            const defaultPosId = effectivePositions[0]?.id || 'JAB-01';

            for (const emp of employees) {
              activeEmpIds.push(String(emp.id));
              const matchedPos = effectivePositions.find(
                p => (p.name || '').trim().toLowerCase() === (emp.role || '').trim().toLowerCase()
              );
              const resolvedPositionId = matchedPos ? matchedPos.id : defaultPosId;

              const leaveDays = Math.max(0, Number(emp.leaveDays) || 0);
              const absentDays = Math.max(0, Number(emp.absentDays) || 0);
              const presentDays = Math.max(0, 26 - leaveDays - absentDays);
              const overtimeHours = Math.max(0, Number(emp.overtimeHours) || 0);
              const baseSalary = Number(emp.baseSalary) || 0;
              const allowance = Number(emp.allowance) || 0;
              const fixedDeduction = Number(emp.deduction) || 0;
              const overtimePay = overtimeHours * (Number(payrollPolicy.overtimeRatePerHour) || 20000);
              const absenceDeduction =
                (leaveDays * (Number(payrollPolicy.leaveDeductionPerDay) || 50000)) +
                (absentDays * (Number(payrollPolicy.absentDeductionPerDay) || 100000));
              const netSalary = Math.max(0, baseSalary + allowance + overtimePay - fixedDeduction - absenceDeduction);

              if (schemaMap.employees) {
                await upsertDynamicRow(client, 'employees', schemaMap.employees, ['employee_id', 'emp_id', 'id'], {
                  employee_id: emp.id,
                  emp_id: emp.id,
                  id: emp.id,
                  position_id: resolvedPositionId,
                  job_position_id: resolvedPositionId,
                  name: emp.name,
                  role: emp.role,
                  position: emp.role,
                  employment_type: emp.employmentType || 'Tetap',
                  status: emp.status || 'Aktif',
                  join_date: emp.joinDate || '2026-01-01',
                  contact: emp.contact || '',
                  base_salary: baseSalary,
                  allowance,
                  deduction: fixedDeduction
                });
              }

              if (schemaMap.attendance_monthly) {
                const attId = `2026-11-${emp.id}`;
                await upsertDynamicRow(client, 'attendance_monthly', schemaMap.attendance_monthly, ['attendance_id', 'id'], {
                  attendance_id: attId,
                  id: attId,
                  period_id: '2026-11',
                  employee_id: emp.id,
                  employee_name: emp.name,
                  working_days: 26,
                  present_days: presentDays,
                  leave_days: leaveDays,
                  absent_days: absentDays,
                  overtime_hours: overtimeHours
                });
              }

              if (schemaMap.payroll_details) {
                const payId = `PAY-2026-11-${emp.id}`;
                await upsertDynamicRow(client, 'payroll_details', schemaMap.payroll_details, ['payroll_id', 'id'], {
                  payroll_id: payId,
                  id: payId,
                  period_id: '2026-11',
                  employee_id: emp.id,
                  employee_name: emp.name,
                  role: emp.role,
                  base_salary: baseSalary,
                  allowance,
                  overtime_pay: overtimePay,
                  fixed_deduction: fixedDeduction,
                  absence_deduction: absenceDeduction,
                  net_salary: netSalary
                });
              }
            }

            if (activeEmpIds.length > 0) {
              if (schemaMap.attendance_monthly && schemaMap.attendance_monthly.has('employee_id')) {
                await client.query(`DELETE FROM attendance_monthly WHERE NOT (employee_id::text = ANY($1::text[]))`, [activeEmpIds]);
              }
              if (schemaMap.payroll_details && schemaMap.payroll_details.has('employee_id')) {
                await client.query(`DELETE FROM payroll_details WHERE NOT (employee_id::text = ANY($1::text[]))`, [activeEmpIds]);
              }
              if (schemaMap.employees) {
                const empPk = ['employee_id', 'emp_id', 'id'].find(c => schemaMap.employees.has(c));
                if (empPk) await client.query(`DELETE FROM employees WHERE NOT (${empPk}::text = ANY($1::text[]))`, [activeEmpIds]);
              }
            }
            syncedCounts.employees = employees.length;
            syncedCounts.attendance_monthly = employees.length;
            syncedCounts.payroll_details = employees.length;
          });
        }

        // Bersihkan job_positions yang sudah dihapus setelah relasi employees diperbarui
        if (schemaMap.job_positions) {
          await runTableStep('job_positions_cleanup', async () => {
            const activePosIds = effectivePositions.map(p => String(p.id));
            const posPk = schemaMap.job_positions.has('position_id') ? 'position_id' : 'id';
            if (activePosIds.length > 0) {
              await client.query(`DELETE FROM job_positions WHERE NOT (${posPk}::text = ANY($1::text[]))`, [activePosIds]);
            }
          });
        }

        // 11. customers (Limit Piutang & Seluruh Pelanggan Faktur agar aman dari Foreign Key)
        if (schemaMap.customers) {
          await runTableStep('customers', async () => {
            const custNames = new Set(Object.keys(customerCreditLimits));
            salesInvoices.forEach(inv => {
              if (inv.customer) custNames.add(inv.customer);
            });
            cashReceipts.forEach(r => {
              if (r.customer) custNames.add(r.customer);
            });
            for (const cName of custNames) {
              const limit = customerCreditLimits[cName] !== undefined ? Number(customerCreditLimits[cName]) : defaultCreditLimit;
              const used = salesInvoices
                .filter(inv => inv.type === 'Kredit' && (inv.customer || '').toLowerCase() === cName.toLowerCase())
                .reduce((s, inv) => s + Math.max(0, (Number(inv.total) || 0) - (Number(inv.paid) || 0)), 0);
              const remaining = Math.max(0, limit - used);

              await upsertDynamicRow(client, 'customers', schemaMap.customers, ['customer_name', 'name', 'id'], {
                customer_name: cName,
                name: cName,
                id: cName,
                credit_limit: limit,
                receivable_used: used,
                credit_remaining: remaining,
                status: remaining <= 0 ? 'Limit Tercapai' : 'Aman'
              });
            }
            syncedCounts.customers = custNames.size;
          });
        }

        // 12. sales_invoices
        if (schemaMap.sales_invoices && Array.isArray(salesInvoices)) {
          await runTableStep('sales_invoices', async () => {
            const activeInvIds = [];
            for (const inv of salesInvoices) {
              activeInvIds.push(String(inv.id));
              const total = Number(inv.total) || 0;
              const paid = Number(inv.paid) || 0;
              await upsertDynamicRow(client, 'sales_invoices', schemaMap.sales_invoices, ['invoice_id', 'id'], {
                invoice_id: inv.id,
                id: inv.id,
                invoice_date: inv.date,
                customer_name: inv.customer,
                payment_type: inv.type,
                account_name: inv.account,
                total_amount: total,
                paid_amount: paid,
                remaining_amount: Math.max(0, total - paid),
                status: inv.status,
                due_date: inv.dueDate || inv.date,
                items_summary: inv.itemsSummary || '',
                recorded_by: inv.recordedBy || ''
              });
            }
            const invPk = schemaMap.sales_invoices.has('invoice_id') ? 'invoice_id' : 'id';
            if (activeInvIds.length > 0) {
              await client.query(`DELETE FROM sales_invoices WHERE NOT (${invPk}::text = ANY($1::text[]))`, [activeInvIds]);
            }
            syncedCounts.sales_invoices = salesInvoices.length;
          });
        }

        // 13. cash_receipts (BKM)
        if (schemaMap.cash_receipts && Array.isArray(cashReceipts)) {
          await runTableStep('cash_receipts', async () => {
            const activeBkmIds = [];
            for (const r of cashReceipts) {
              activeBkmIds.push(String(r.id));
              await upsertDynamicRow(client, 'cash_receipts', schemaMap.cash_receipts, ['receipt_id', 'bkm_id', 'id'], {
                receipt_id: r.id,
                bkm_id: r.id,
                id: r.id,
                receipt_date: r.date,
                date: r.date,
                invoice_id: r.invoiceId,
                customer_name: r.customer,
                customer: r.customer,
                payment_method: r.method,
                method: r.method,
                account_name: r.account,
                account: r.account,
                amount: Number(r.amount) || 0,
                note: r.note || '',
                recorded_by: r.recordedBy || ''
              });
            }
            const bkmPk = ['receipt_id', 'bkm_id', 'id'].find(c => schemaMap.cash_receipts.has(c));
            if (bkmPk && activeBkmIds.length > 0) {
              await client.query(`DELETE FROM cash_receipts WHERE NOT (${bkmPk}::text = ANY($1::text[]))`, [activeBkmIds]);
            }
            syncedCounts.cash_receipts = cashReceipts.length;
          });
        }

        // 14 & 15. journal_entries & journal_lines (JU, AJP, Modal, Prive, Tutup Buku)
        if (schemaMap.journal_entries && Array.isArray(journalEntries)) {
          await runTableStep('journal_entries', async () => {
            const activeJuIds = [];
            for (const j of journalEntries) {
              activeJuIds.push(String(j.id));
              await upsertDynamicRow(client, 'journal_entries', schemaMap.journal_entries, ['entry_id', 'journal_id', 'id'], {
                entry_id: j.id,
                journal_id: j.id,
                id: j.id,
                entry_date: j.date,
                journal_date: j.date,
                date: j.date,
                ref_no: j.ref || '',
                reference: j.ref || '',
                ref: j.ref || '',
                description: j.description || '',
                memo: j.description || '',
                entry_type: j.type || 'Umum',
                journal_type: j.type || 'Umum',
                type: j.type || 'Umum'
              });

              if (schemaMap.journal_lines) {
                const jlCols = schemaMap.journal_lines;
                const fkCol = ['entry_id', 'journal_id'].find(c => jlCols.has(c));
                if (fkCol) {
                  await client.query(`DELETE FROM journal_lines WHERE ${fkCol}::text = $1`, [String(j.id)]);
                  const linesArr = j.lines || [];
                  for (let lIdx = 0; lIdx < linesArr.length; lIdx++) {
                    const line = linesArr[lIdx];
                    const parts = String(line.account || '').split(' ');
                    const accCode = parts[0] || '';
                    const accName = parts.slice(1).join(' ') || line.account;

                    const candidateLine = fillMissingNotNullColumns('journal_lines', {
                      [fkCol]: j.id,
                      account_code: accCode,
                      account_name: accName,
                      account: line.account,
                      debit: Number(line.debit) || 0,
                      credit: Number(line.credit) || 0
                    }, jlCols, lIdx + 1);

                    const cols = Object.keys(candidateLine).filter(
                      k => jlCols.has(k) && k !== 'line_id' && candidateLine[k] !== undefined
                    );
                    if (cols.length > 0) {
                      const vals = cols.map(c => coerceColumnValue('journal_lines', c, candidateLine[c], jlCols));
                      const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
                      await client.query(`INSERT INTO journal_lines (${cols.join(', ')}) VALUES (${ph})`, vals);
                    }
                  }
                }
              }
            }

            const jePk = ['entry_id', 'journal_id', 'id'].find(c => schemaMap.journal_entries.has(c));
            if (jePk && activeJuIds.length > 0) {
              await client.query(`DELETE FROM journal_entries WHERE NOT (${jePk}::text = ANY($1::text[]))`, [activeJuIds]);
              if (schemaMap.journal_lines) {
                const fkCol = ['entry_id', 'journal_id'].find(c => schemaMap.journal_lines.has(c));
                if (fkCol) {
                  await client.query(`DELETE FROM journal_lines WHERE NOT (${fkCol}::text = ANY($1::text[]))`, [activeJuIds]);
                }
              }
            }
            syncedCounts.journal_entries = activeJuIds.length;
          });
        }

        // 16. sia_app_state (Snapshot JSONB lengkap)
        const saveStateRes = await client.query(
          `INSERT INTO sia_app_state (id, payload, updated_at)
           VALUES ('main', $1::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
           RETURNING updated_at`,
          [JSON.stringify(state)]
        );
        syncedCounts.sia_app_state = 1;

        await client.query('COMMIT');

        return res.status(200).json({
          ok: true,
          updatedAt: saveStateRes.rows[0]?.updated_at || new Date().toISOString(),
          syncedCounts,
          warnings: syncWarnings
        });
      } catch (txErr) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw txErr;
      } finally {
        client.release();
      }
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
