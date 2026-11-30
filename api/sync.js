import pg from 'pg';

const { Pool } = pg;

let pool;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }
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

// Helper Upsert Dinamis: menyesuaikan kolom yang tersedia di Neon tanpa error constraint
async function upsertDynamicRow(db, tableName, colsSet, pkCandidates, candidateData) {
  if (!colsSet || colsSet.size === 0) return;
  const pkCol = pkCandidates.find(c => colsSet.has(c) && candidateData[c] !== undefined && candidateData[c] !== null);
  if (!pkCol) return;

  const validCols = Object.keys(candidateData).filter(
    k => colsSet.has(k) && candidateData[k] !== undefined
  );
  if (validCols.length === 0) return;

  const pkVal = candidateData[pkCol];
  const updateCols = validCols.filter(c => c !== pkCol);

  if (updateCols.length > 0) {
    const setClause = updateCols.map((c, idx) => `${c} = $${idx + 2}`).join(', ');
    const updateVals = [pkVal, ...updateCols.map(c => candidateData[c])];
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
  const insertVals = validCols.map(c => candidateData[c]);
  await db.query(
    `INSERT INTO ${tableName} (${validCols.join(', ')}) VALUES (${placeholders})`,
    insertVals
  );
}

export default async function handler(req, res) {
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ ok: false, error: 'DATABASE_URL belum diisi di Environment Variables.' });
  }

  try {
    const db = getPool();

    // Pastikan tabel snapshot & tabel inti tersedia
    await db.query(`
      CREATE TABLE IF NOT EXISTS sia_app_state (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await db.query(`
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
      )
    `);

    await db.query(`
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
      )
    `);

    // Ambil daftar kolom seluruh tabel di schema public
    const colsRes = await db.query(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
    `);
    const schemaMap = {};
    colsRes.rows.forEach(r => {
      if (!schemaMap[r.table_name]) schemaMap[r.table_name] = new Set();
      schemaMap[r.table_name].add(r.column_name);
    });

    if (req.method === 'GET') {
      const stateRes = await db.query(`SELECT payload FROM sia_app_state WHERE id = 'main' LIMIT 1`);
      const menuRes = schemaMap.menu_items
        ? await db.query(`SELECT * FROM menu_items ORDER BY menu_id ASC`)
        : { rows: [] };

      return res.status(200).json({
        ok: true,
        state: stateRes.rows[0]?.payload || null,
        tablesDetected: Object.keys(schemaMap).sort(),
        menuItems: menuRes.rows.map(m => ({
          id: m.menu_id,
          name: m.name,
          category: m.category,
          emoji: m.emoji,
          price: Number(m.price),
          hpp: Number(m.hpp),
          stock: Number(m.stock ?? 30),
          status: m.status || 'Tersedia',
          desc: m.description || m.desc || ''
        }))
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

      // 1. accounting_periods
      if (schemaMap.accounting_periods) {
        await upsertDynamicRow(db, 'accounting_periods', schemaMap.accounting_periods, ['period_id', 'id'], {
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
      }

      // 2. accounts (18 COA)
      if (schemaMap.accounts) {
        for (const coa of DEFAULT_COA) {
          await upsertDynamicRow(db, 'accounts', schemaMap.accounts, ['account_code', 'code', 'id'], {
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
      }

      // 3. app_settings
      if (schemaMap.app_settings) {
        const settingsList = [
          { key: 'default_credit_limit', val: String(defaultCreditLimit), desc: 'Limit piutang default pelanggan baru' },
          { key: 'overtime_rate_per_hour', val: String(payrollPolicy.overtimeRatePerHour), desc: 'Tarif lembur per jam karyawan' },
          { key: 'leave_deduction_per_day', val: String(payrollPolicy.leaveDeductionPerDay), desc: 'Potongan izin/sakit per hari' },
          { key: 'absent_deduction_per_day', val: String(payrollPolicy.absentDeductionPerDay), desc: 'Potongan alpa/mangkir per hari' },
          { key: 'period_is_closed', val: String(isClosed), desc: 'Status tutup buku periode November 2026' }
        ];
        for (const st of settingsList) {
          await upsertDynamicRow(db, 'app_settings', schemaMap.app_settings, ['setting_key', 'key', 'id'], {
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
      }

      // 4. menu_items
      if (schemaMap.menu_items && Array.isArray(menuItems)) {
        const activeMenuIds = [];
        for (const m of menuItems) {
          activeMenuIds.push(m.id);
          await upsertDynamicRow(db, 'menu_items', schemaMap.menu_items, ['menu_id', 'id'], {
            menu_id: m.id,
            id: m.id,
            name: m.name,
            category: m.category,
            emoji: m.emoji,
            price: Number(m.price) || 0,
            hpp: Number(m.hpp) || 0,
            stock: Number(m.stock ?? 30),
            status: m.status || 'Tersedia',
            description: m.desc || '',
            updated_by: m.updatedBy || 'Sistem',
            updated_at: m.updatedAt || ''
          });
        }
        const menuPk = schemaMap.menu_items.has('menu_id') ? 'menu_id' : 'id';
        if (activeMenuIds.length > 0) {
          await db.query(`DELETE FROM menu_items WHERE NOT (${menuPk} = ANY($1::text[]))`, [activeMenuIds]);
        }
        syncedCounts.menu_items = activeMenuIds.length;
      }

      // 5. menu_audit_logs
      if (schemaMap.menu_audit_logs && Array.isArray(menuAuditLogs)) {
        await db.query(`DELETE FROM menu_audit_logs`);
        for (const log of menuAuditLogs) {
          const cols = [];
          const vals = [];
          const addCol = (colName, val) => {
            if (schemaMap.menu_audit_logs.has(colName)) {
              cols.push(colName);
              vals.push(val);
            }
          };
          addCol('logged_at', log.time || '');
          addCol('created_at', log.time || '');
          addCol('actor', log.actor || '');
          addCol('action', log.action || '');
          addCol('target', log.target || '');
          addCol('detail', log.detail || '');
          if (cols.length > 0) {
            const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
            await db.query(`INSERT INTO menu_audit_logs (${cols.join(', ')}) VALUES (${ph})`, vals);
          }
        }
        syncedCounts.menu_audit_logs = menuAuditLogs.length;
      }

      // 6. price_history_logs
      if (schemaMap.price_history_logs && Array.isArray(priceHistoryLogs)) {
        for (const p of priceHistoryLogs) {
          await upsertDynamicRow(db, 'price_history_logs', schemaMap.price_history_logs, ['price_log_id', 'id'], {
            price_log_id: p.id,
            id: p.id,
            logged_at: p.date || '',
            menu_id: p.menuId || '',
            menu_name: p.menuName || '',
            change_type: p.changeType || 'UPDATE',
            old_price: Number(p.oldPrice) || 0,
            new_price: Number(p.newPrice) || 0,
            old_hpp: Number(p.oldHpp) || 0,
            new_hpp: Number(p.newHpp) || 0,
            actor: p.actor || '',
            reason: p.reason || ''
          });
        }
        syncedCounts.price_history_logs = priceHistoryLogs.length;
      }

      // 7. job_positions
      if (schemaMap.job_positions && Array.isArray(jobPositions)) {
        const activePosIds = [];
        for (const pos of jobPositions) {
          activePosIds.push(pos.id);
          await upsertDynamicRow(db, 'job_positions', schemaMap.job_positions, ['position_id', 'id'], {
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
        const posPk = schemaMap.job_positions.has('position_id') ? 'position_id' : 'id';
        if (activePosIds.length > 0) {
          await db.query(`DELETE FROM job_positions WHERE NOT (${posPk} = ANY($1::text[]))`, [activePosIds]);
        }
        syncedCounts.job_positions = activePosIds.length;
      }

      // 8, 9, 10. employees, attendance_monthly & payroll_details
      if (Array.isArray(employees)) {
        for (const emp of employees) {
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
            await upsertDynamicRow(db, 'employees', schemaMap.employees, ['employee_id', 'emp_id', 'id'], {
              employee_id: emp.id,
              emp_id: emp.id,
              id: emp.id,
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
            await upsertDynamicRow(db, 'attendance_monthly', schemaMap.attendance_monthly, ['attendance_id', 'id'], {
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
            await upsertDynamicRow(db, 'payroll_details', schemaMap.payroll_details, ['payroll_id', 'id'], {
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
        syncedCounts.employees = employees.length;
        syncedCounts.attendance_monthly = employees.length;
        syncedCounts.payroll_details = employees.length;
      }

      // 11. customers (Limit Piutang & Saldo Terpakai)
      if (schemaMap.customers) {
        const custNames = new Set(Object.keys(customerCreditLimits));
        salesInvoices.forEach(inv => {
          if (inv.type === 'Kredit' && inv.customer) custNames.add(inv.customer);
        });
        for (const cName of custNames) {
          const limit = customerCreditLimits[cName] !== undefined ? Number(customerCreditLimits[cName]) : defaultCreditLimit;
          const used = salesInvoices
            .filter(inv => (inv.customer || '').toLowerCase() === cName.toLowerCase())
            .reduce((s, inv) => s + Math.max(0, (Number(inv.total) || 0) - (Number(inv.paid) || 0)), 0);
          const remaining = Math.max(0, limit - used);

          await upsertDynamicRow(db, 'customers', schemaMap.customers, ['customer_name', 'name', 'id'], {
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
      }

      // 12. sales_invoices
      if (schemaMap.sales_invoices && Array.isArray(salesInvoices)) {
        for (const inv of salesInvoices) {
          const total = Number(inv.total) || 0;
          const paid = Number(inv.paid) || 0;
          await upsertDynamicRow(db, 'sales_invoices', schemaMap.sales_invoices, ['invoice_id', 'id'], {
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
        syncedCounts.sales_invoices = salesInvoices.length;
      }

      // 13. cash_receipts (BKM)
      if (schemaMap.cash_receipts && Array.isArray(cashReceipts)) {
        for (const r of cashReceipts) {
          await upsertDynamicRow(db, 'cash_receipts', schemaMap.cash_receipts, ['receipt_id', 'bkm_id', 'id'], {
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
        syncedCounts.cash_receipts = cashReceipts.length;
      }

      // 14 & 15. journal_entries & journal_lines (JU, AJP, Modal, Prive, Tutup Buku)
      if (schemaMap.journal_entries && Array.isArray(journalEntries)) {
        const activeJuIds = [];
        for (const j of journalEntries) {
          activeJuIds.push(j.id);
          await upsertDynamicRow(db, 'journal_entries', schemaMap.journal_entries, ['entry_id', 'journal_id', 'id'], {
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
              await db.query(`DELETE FROM journal_lines WHERE ${fkCol} = $1`, [j.id]);
              for (const line of (j.lines || [])) {
                const parts = String(line.account || '').split(' ');
                const accCode = parts[0] || '';
                const accName = parts.slice(1).join(' ') || line.account;

                const cols = [fkCol];
                const vals = [j.id];
                if (jlCols.has('account_code')) { cols.push('account_code'); vals.push(accCode); }
                if (jlCols.has('account_name')) { cols.push('account_name'); vals.push(accName); }
                if (jlCols.has('account')) { cols.push('account'); vals.push(line.account); }
                if (jlCols.has('debit')) { cols.push('debit'); vals.push(Number(line.debit) || 0); }
                if (jlCols.has('credit')) { cols.push('credit'); vals.push(Number(line.credit) || 0); }

                const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
                await db.query(`INSERT INTO journal_lines (${cols.join(', ')}) VALUES (${ph})`, vals);
              }
            }
          }
        }

        const jePk = ['entry_id', 'journal_id', 'id'].find(c => schemaMap.journal_entries.has(c));
        if (jePk && activeJuIds.length > 0) {
          await db.query(`DELETE FROM journal_entries WHERE NOT (${jePk} = ANY($1::text[]))`, [activeJuIds]);
          if (schemaMap.journal_lines) {
            const fkCol = ['entry_id', 'journal_id'].find(c => schemaMap.journal_lines.has(c));
            if (fkCol) {
              await db.query(`DELETE FROM journal_lines WHERE NOT (${fkCol} = ANY($1::text[]))`, [activeJuIds]);
            }
          }
        }
        syncedCounts.journal_entries = activeJuIds.length;
      }

      // 16. sia_app_state (Snapshot JSONB lengkap)
      await db.query(
        `INSERT INTO sia_app_state (id, payload, updated_at)
         VALUES ('main', $1::jsonb, NOW())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [JSON.stringify(state)]
      );
      syncedCounts.sia_app_state = 1;

      return res.status(200).json({ ok: true, syncedCounts });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
