const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const { authenticateRequest } = require('../auth-service');
const academicMaterialsHandler = require('../academic-material-service');
const ATTENDANCE_PERCENTAGE_EDITOR_USER_ID = '3bbc9a2d-26ec-4278-adbd-36c7cec46316';

const sanitizeText = (val, maxLen = 150) => {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
};

const parseBody = async (req) => {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
};

const safeNumber = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const hasGrades = (grades) => grades && typeof grades === 'object' && Object.keys(grades).length > 0;

const normalizeAttendancePercentageOverrides = (overrides) => {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return null;
  if (Object.keys(overrides).some((key) => !['bySubject', 'totals'].includes(key))) return null;
  const allowedPeriods = new Set(['1er', '2do', '3er', 'total']);
  const normalizePercentages = (percentages) => {
    if (!percentages || typeof percentages !== 'object' || Array.isArray(percentages)) return null;
    const normalized = {};
    for (const [period, value] of Object.entries(percentages)) {
      if (!allowedPeriods.has(period) || typeof value !== 'number'
        || !Number.isFinite(value) || value < 0 || value > 100) return null;
      normalized[period] = value;
    }
    return normalized;
  };
  const bySubject = overrides.bySubject === undefined ? {} : overrides.bySubject;
  const totals = normalizePercentages(overrides.totals === undefined ? {} : overrides.totals);
  if (typeof bySubject !== 'object' || Array.isArray(bySubject) || !totals) return null;

  const normalizedBySubject = {};
  for (const [subjectId, percentages] of Object.entries(bySubject)) {
    if (!/^[a-z0-9-]{1,80}$/i.test(subjectId)) return null;
    const normalizedPercentages = normalizePercentages(percentages);
    if (!normalizedPercentages) return null;
    normalizedBySubject[subjectId] = normalizedPercentages;
  }
  return { bySubject: normalizedBySubject, totals };
};

const normalizePersonName = (name) => String(name || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .trim()
  .replace(/\s+/g, ' ');

const isAngelaCamilaAbreu = (student) => (
  String(student?.cedula || '').replace(/\D/g, '') === '36704008'
  && normalizePersonName(student?.name) === 'angela camila abreu veloz'
);

const normalizePendingSubjects = (pendingSubjects, expectedRevisionCount = null) => {
  if (!Array.isArray(pendingSubjects)) return null;
  const normalized = [];
  const subjectIds = new Set();
  for (const subject of pendingSubjects) {
    if (!subject || typeof subject.subjectId !== 'string' || !subject.subjectId.trim()
      || typeof subject.subjectLabel !== 'string' || !subject.subjectLabel.trim()
      || !Array.isArray(subject.revisions)
      || (expectedRevisionCount === null
        ? subject.revisions.length < 3 || subject.revisions.length > 4
        : subject.revisions.length !== expectedRevisionCount)) return null;
    const subjectId = subject.subjectId.trim();
    if (subjectIds.has(subjectId)) return null;
    subjectIds.add(subjectId);
    const revisions = [];
    for (const revision of subject.revisions) {
      if (revision === null || revision === '') {
        revisions.push(null);
        continue;
      }
      const grade = Number(revision);
      if (!Number.isInteger(grade) || grade < 1 || grade > 20) return null;
      revisions.push(grade);
    }
    normalized.push({
      subjectId,
      subjectLabel: subject.subjectLabel.trim(),
      revisions,
    });
  }
  return normalized;
};

const normalizeStudent = (student) => ({
  ...student,
  pendingSubjects: Array.isArray(student?.pending_subjects) ? student.pending_subjects : [],
  matterPendingSubjects: Array.isArray(student?.matter_pending_subjects) ? student.matter_pending_subjects : [],
  attendancePercentageOverrides: student?.attendance_percentage_overrides || { bySubject: {}, totals: {} },
});

const getSupabaseError = (data, fallback) => {
  const message = data.message || data.error || fallback;
  if (/grades.*(schema cache|column)|column.*grades/i.test(message)) {
    return 'Supabase aún no tiene la columna grades. Ejecuta supabase-grades.sql en el editor SQL de Supabase para habilitar el guardado de notas.';
  }
  if (/matter_pending_subjects.*(schema cache|column)|column.*matter_pending_subjects/i.test(message)) {
    return 'Supabase aún no tiene la columna matter_pending_subjects. Ejecuta supabase-matter-pending-subjects.sql en el editor SQL de Supabase para habilitar el módulo Materia Pendiente.';
  }
  if (/pending_subjects.*(schema cache|column)|column.*pending_subjects/i.test(message)) {
    return 'Supabase aún no tiene la columna pending_subjects. Ejecuta supabase-pending-subjects.sql en el editor SQL de Supabase para habilitar las materias pendientes.';
  }
  if (/attendance_percentage_overrides.*(schema cache|column)|column.*attendance_percentage_overrides/i.test(message)) {
    return 'Supabase aún no tiene la columna attendance_percentage_overrides. Ejecuta supabase-attendance-percentage-overrides.sql en el editor SQL de Supabase para habilitar la edición manual de porcentajes de asistencia.';
  }
  return message;
};

const supabaseFetch = async (path, options = {}) => {
  const url = `${SUPABASE_URL}/rest/v1${path}`;
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  return fetch(url, { ...options, headers });
};

const saveAuditLog = async ({ actorName, action, entityType, entityId, studentName, details }) => {
  if (!SUPABASE_URL || !SUPABASE_KEY) return;
  await supabaseFetch('/audit_logs', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify([{
      actor_name: String(actorName || '').trim() || 'Usuario no identificado',
      action,
      entity_type: entityType,
      entity_id: entityId ? String(entityId) : null,
      student_name: studentName || null,
      details: details && typeof details === 'object' ? details : {},
    }]),
  }).catch(() => null);
};

const fetchAttendanceHistory = async (studentIds, startDate, endDate) => {
  const filters = [
    `student_id=in.(${studentIds.map((id) => encodeURIComponent(String(id))).join(',')})`,
    `select=student_id,date,subject,status`,
    `order=date.asc`,
    `limit=1000`,
  ];
  if (startDate && endDate) {
    filters.push(`date=gte.${encodeURIComponent(startDate)}`, `date=lte.${encodeURIComponent(endDate)}`);
  }

  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const response = await supabaseFetch(`/attendances?${filters.join('&')}`, {
      headers: { Range: `${offset}-${offset + pageSize - 1}` },
    });
    const batch = await response.json().catch(() => []);
    if (!response.ok) {
      throw new Error(batch.message || batch.error || 'No se pudo consultar el historial de asistencia.');
    }
    if (!Array.isArray(batch)) throw new Error('Supabase devolvió un historial de asistencia inválido.');
    rows.push(...batch);
    if (batch.length < pageSize) return rows;
  }
};

const findAngelaPercentageEditorStudent = async () => {
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const response = await supabaseFetch('/students?select=id,name,cedula&order=name.asc', {
      headers: { Range: `${offset}-${offset + pageSize - 1}` },
    });
    const batch = await response.json().catch(() => []);
    if (!response.ok) {
      throw new Error(batch.message || batch.error || 'No se pudo buscar la boleta de Angela.');
    }
    if (!Array.isArray(batch)) throw new Error('Supabase devolvió una lista de estudiantes inválida.');
    const targetStudent = batch.find(isAngelaCamilaAbreu);
    if (targetStudent) return targetStudent;
    if (batch.length < pageSize) return null;
  }
};

module.exports = async function handler(req, res) {
  if (req.query?.resource === 'academic-materials') {
    return academicMaterialsHandler(req, res);
  }

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const isAngelaPercentageEditorLookup = req.method === 'GET'
    && req.query?.attendancePercentageEditor === 'angela';
  const isPublicStudentLookup = req.method === 'GET'
    && (req.query?.id || req.query?.cedula)
    && !isAngelaPercentageEditorLookup;
  if (!isPublicStudentLookup || req.headers?.authorization) {
    try {
      const auth = await authenticateRequest(req);
      if (!auth.ok) {
        return res.status(auth.status).json({ error: auth.error });
      }
      req.authProfile = auth.profile;
    } catch (error) {
      console.error('Student API session validation error:', error);
      return res.status(500).json({ error: 'No se pudo validar la sesión.' });
    }
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({ error: 'Falta SUPABASE_URL o SUPABASE_KEY en Vercel.' });
  }

  try {
    if (req.method === 'GET') {
      const year = req.query?.year;
      let id = req.query?.id;
      const cedula = req.query?.cedula;
      const attendanceStartDate = req.query?.attendanceStartDate;
      const attendanceEndDate = req.query?.attendanceEndDate;
      const isValidDate = (date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
      if ((attendanceStartDate && !isValidDate(attendanceStartDate))
        || (attendanceEndDate && !isValidDate(attendanceEndDate))) {
        return res.status(400).json({ error: 'El rango de fechas de asistencia no es válido.' });
      }
      if (isAngelaPercentageEditorLookup) {
        if (req.authProfile?.user_id !== ATTENDANCE_PERCENTAGE_EDITOR_USER_ID) {
          return res.status(403).json({ error: 'Solo Andy Suárez puede abrir esta boleta para editarla.' });
        }
        const targetStudent = await findAngelaPercentageEditorStudent();
        if (!targetStudent) {
          return res.status(404).json({
            error: 'No se encontró el registro de Angela Camila Abreu Veloz con la cédula 36704008.',
          });
        }
        id = targetStudent.id;
      }
      const filters = [];
      if (year) filters.push(`year=eq.${encodeURIComponent(String(year))}`);
      if (id) filters.push(`id=eq.${encodeURIComponent(String(id))}`);
      if (cedula) filters.push(`cedula=eq.${encodeURIComponent(String(cedula))}`);
      const query = `?${['select=*', ...filters, 'order=name.asc'].join('&')}`;
      const response = await supabaseFetch(`/students${query}`);
      const data = await response.json().catch(() => []);
      if (!response.ok) {
        return res.status(response.status).json({ error: data.message || data.error || 'No se pudo consultar estudiantes.' });
      }

      const students = Array.isArray(data) ? data.map(normalizeStudent) : [];
      const attendanceDate = req.query?.date;
      if (attendanceDate && students.length) {
        const attendanceResponse = await supabaseFetch(
          `/attendances?date=eq.${encodeURIComponent(String(attendanceDate))}&select=student_id,subject,status,email_sent_at`
        );
        const attendanceRows = await attendanceResponse.json().catch(() => []);
        if (!attendanceResponse.ok) {
          return res.status(attendanceResponse.status).json({
            error: attendanceRows.message || attendanceRows.error || 'No se pudo consultar la asistencia por fecha.',
          });
        }

        const studentsById = new Map(students.map((student) => [String(student.id), student]));
        students.forEach((student) => {
          const attendanceByDate = student.attendance_by_date || student.attendanceByDate || {};
          attendanceByDate[attendanceDate] = {};
          student.attendance_by_date = attendanceByDate;
        });
        attendanceRows.forEach((row) => {
          const student = studentsById.get(String(row.student_id));
          if (!student || row.email_sent_at) return;
          const attendanceByDate = student.attendance_by_date;
          attendanceByDate[attendanceDate][row.subject] = row.status;
        });
      } else if ((id || cedula || isAngelaPercentageEditorLookup) && students.length) {
        const attendanceRows = await fetchAttendanceHistory(
          students.map((student) => student.id),
          attendanceStartDate,
          attendanceEndDate,
        );
        const studentsById = new Map(students.map((student) => [String(student.id), student]));
        attendanceRows.forEach((row) => {
          const student = studentsById.get(String(row.student_id));
          if (!student || !row.date || !row.subject) return;
          const attendanceByDate = student.attendance_by_date || student.attendanceByDate || {};
          attendanceByDate[row.date] = attendanceByDate[row.date] || {};
          attendanceByDate[row.date][row.subject] = row.status;
          student.attendance_by_date = attendanceByDate;
        });
      }

      return res.status(200).json(students);
    }

    if (req.method === 'POST') {
      const body = await parseBody(req);
      const rawYear = body?.year ?? body?.selectedYear ?? body?.anio ?? body?.anio ?? 1;
      const {
        id, name, cedula, email, phone, BoletaVisible, paymentStatus, paidAmount, payments, grades, attendance,
        attendanceByDate, pendingSubjects, matterPendingSubjects,
      } = body || {};
      const year = Number(rawYear);

      if (!name || Number.isNaN(year)) {
        return res.status(400).json({ error: 'Falta nombre o el año es inválido.' });
      }
      const normalizedPendingSubjects = pendingSubjects === undefined ? [] : normalizePendingSubjects(pendingSubjects);
      if (!normalizedPendingSubjects) {
        return res.status(400).json({ error: 'Las materias pendientes o sus notas de revisión no son válidas.' });
      }
      const normalizedMatterPendingSubjects = matterPendingSubjects === undefined
        ? []
        : normalizePendingSubjects(matterPendingSubjects, 4);
      if (!normalizedMatterPendingSubjects) {
        return res.status(400).json({ error: 'Las materias pendientes o sus notas M1, M2, M3 y M4 no son válidas.' });
      }

      const payload = {
        id: sanitizeText(id || `student-${Date.now()}`, 60),
        name: sanitizeText(name, 120),
        cedula: cedula ? sanitizeText(cedula, 25) : null,
        email: email ? sanitizeText(email, 100) : null,
        phone: phone ? sanitizeText(phone, 30) : null,
        year,
        status: body?.status || '',
        BoletaVisible: BoletaVisible === 'SI' ? 'SI' : 'NO',
        payment_status: paymentStatus || 'no_pago',
        paid_amount: safeNumber(paidAmount, 0),
        payments: payments || {},
        ...(hasGrades(grades) ? { grades } : {}),
        pending_subjects: normalizedPendingSubjects,
        matter_pending_subjects: normalizedMatterPendingSubjects,
        attendance: attendance || {},
        attendance_by_date: attendanceByDate || {},
      };

      const response = await supabaseFetch('/students?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
        body: JSON.stringify([payload]),
      });
      const data = await response.json().catch(() => []);

      if (!response.ok) {
        return res.status(response.status).json({
          error: getSupabaseError(data, 'Supabase rechazó el estudiante.'),
        });
      }

      const saved = Array.isArray(data) ? data[0] : data;
      await saveAuditLog({
        actorName: body?.actorName,
        action: req.method === 'DELETE' ? 'Eliminó estudiante' : req.method === 'PATCH' ? 'Modificó datos del estudiante' : 'Agregó estudiante',
        entityType: 'student',
        entityId: saved?.id || payload.id,
        studentName: saved?.name || payload.name,
        details: req.method === 'PATCH' ? { cambios: changes } : { year: payload.year, cedula: payload.cedula || '' },
      });
      return res.status(201).json(normalizeStudent(saved || payload));
    }

    if (req.method === 'PATCH') {
      const body = await parseBody(req);
      const {
        id, name, cedula, email, phone, year, BoletaVisible, paymentStatus, paidAmount, payments, grades, attendance,
        attendanceByDate, pendingSubjects, matterPendingSubjects, attendancePercentageOverrides,
      } = body || {};

      if (!id) {
        return res.status(400).json({ error: 'Falta id del estudiante.' });
      }
      let normalizedAttendancePercentageOverrides;
      if (attendancePercentageOverrides !== undefined) {
        if (req.authProfile?.user_id !== ATTENDANCE_PERCENTAGE_EDITOR_USER_ID) {
          return res.status(403).json({ error: 'Solo Andy Suárez puede editar estos porcentajes de asistencia.' });
        }
        normalizedAttendancePercentageOverrides = normalizeAttendancePercentageOverrides(attendancePercentageOverrides);
        if (!normalizedAttendancePercentageOverrides) {
          return res.status(400).json({ error: 'Los porcentajes de asistencia deben ser valores entre 0 y 100.' });
        }
        const studentResponse = await supabaseFetch(
          `/students?id=eq.${encodeURIComponent(String(id))}&select=id,name,cedula`,
        );
        const studentData = await studentResponse.json().catch(() => []);
        if (!studentResponse.ok) {
          return res.status(studentResponse.status).json({
            error: getSupabaseError(studentData, 'No se pudo validar el estudiante para editar la asistencia.'),
          });
        }
        const targetStudent = Array.isArray(studentData) ? studentData[0] : null;
        if (!targetStudent || !isAngelaCamilaAbreu(targetStudent)) {
          return res.status(403).json({ error: 'La edición manual solo está habilitada para Angela Camila Abreu Veloz.' });
        }
      }
      const normalizedPendingSubjects = pendingSubjects === undefined
        ? undefined
        : normalizePendingSubjects(pendingSubjects);
      if (pendingSubjects !== undefined && !normalizedPendingSubjects) {
        return res.status(400).json({ error: 'Las materias pendientes o sus notas de revisión no son válidas.' });
      }
      const normalizedMatterPendingSubjects = matterPendingSubjects === undefined
        ? undefined
        : normalizePendingSubjects(matterPendingSubjects, 4);
      if (matterPendingSubjects !== undefined && !normalizedMatterPendingSubjects) {
        return res.status(400).json({ error: 'Las materias pendientes o sus notas M1, M2, M3 y M4 no son válidas.' });
      }

      const changes = {};
      if (name !== undefined) changes.name = name;
      if (cedula !== undefined) changes.cedula = cedula;
      if (email !== undefined) changes.email = email;
      if (phone !== undefined) changes.phone = phone;
      if (year !== undefined) changes.year = Number(year);
      if (BoletaVisible !== undefined) changes.BoletaVisible = BoletaVisible === 'SI' ? 'SI' : 'NO';
      if (paymentStatus !== undefined) changes.payment_status = paymentStatus;
      if (paidAmount !== undefined) changes.paid_amount = safeNumber(paidAmount, 0);
      if (payments !== undefined) changes.payments = payments;
      if (hasGrades(grades)) changes.grades = grades;
      if (normalizedPendingSubjects !== undefined) changes.pending_subjects = normalizedPendingSubjects;
      if (normalizedMatterPendingSubjects !== undefined) changes.matter_pending_subjects = normalizedMatterPendingSubjects;
      if (attendance !== undefined) changes.attendance = attendance;
      if (attendanceByDate !== undefined) changes.attendance_by_date = attendanceByDate;
      if (normalizedAttendancePercentageOverrides !== undefined) {
        changes.attendance_percentage_overrides = normalizedAttendancePercentageOverrides;
      }
      if (body?.status !== undefined) changes.status = body.status;

      const response = await supabaseFetch(`/students?id=eq.${encodeURIComponent(String(id))}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(changes),
      });
      const data = await response.json().catch(() => []);

      if (!response.ok) {
        return res.status(response.status).json({ error: getSupabaseError(data, 'Supabase rechazó la actualización.') });
      }

      const updated = Array.isArray(data) ? data[0] : data;
      await saveAuditLog({
        actorName: body.actorName,
        action: 'Modificó datos del estudiante',
        entityType: 'student',
        entityId: String(id),
        studentName: name || updated?.name || String(id),
        details: { campos_modificados: Object.keys(changes), cambios: changes },
      });
      return res.status(200).json(normalizeStudent(updated || { id }));
    }

    if (req.method === 'DELETE') {
      const body = await parseBody(req);
      const id = req.query?.id || body.id;
      if (!id) {
        return res.status(400).json({ error: 'Falta id para eliminar.' });
      }

      const beforeResponse = await supabaseFetch(`/students?id=eq.${encodeURIComponent(String(id))}&select=*`);
      const beforeData = await beforeResponse.json().catch(() => []);
      const deletedStudent = Array.isArray(beforeData) ? beforeData[0] : beforeData;
      const response = await supabaseFetch(`/students?id=eq.${encodeURIComponent(String(id))}`, {
        method: 'DELETE',
      });

      if (response.status === 204 || response.ok) {
        await saveAuditLog({
          actorName: body.actorName || req.query?.actorName,
          action: 'Eliminó estudiante',
          entityType: 'student',
          entityId: String(id),
          studentName: deletedStudent?.name || String(id),
          details: { datos_eliminados: deletedStudent || { id } },
        });
        return res.status(200).json({ success: true, id });
      }

      const data = await response.json().catch(() => ({}));
      return res.status(response.status).json({ error: data.message || data.error || 'No se pudo eliminar el estudiante.' });
    }

    return res.status(405).json({ error: 'Method Not Allowed', allowed: ['GET', 'POST', 'PATCH', 'DELETE'] });
  } catch (error) {
    return res.status(500).json({ error: 'Error en la API de estudiantes.', details: error.message });
  }
};
