const express = require('express');
const cors = require('cors');
const axios = require('axios');
const nodemailer = require('nodemailer');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');

dotenv.config();

const {
  handleLogin,
  handleLogout,
  handleRefresh,
  requireTeacherSession,
  canEditAttendancePercentages,
  canEditAdminReportCards,
} = require('./auth-service');
const app = express();
const PORT = process.env.PORT || 3000;
const PHONE_NUMBER_ID = process.env.WABA_PHONE_NUMBER_ID;
const ACCESS_TOKEN = process.env.WABA_TOKEN;
const GMAIL_USER = process.env.GMAIL_USER;
const GMAIL_PASS = process.env.GMAIL_PASS;
const EMAIL_FROM = process.env.EMAIL_FROM || GMAIL_USER;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const ATTENDANCE_FILE = path.join(__dirname, 'attendance-data.json');
const AUDIT_FILE = path.join(__dirname, 'audit-log-data.json');
const IS_SUPABASE_CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_KEY);

const timeoutMs = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout en Supabase.')), ms));

const supabaseFetch = async (pathName, options = {}) => {
  if (!IS_SUPABASE_CONFIGURED) {
    throw new Error('Supabase no está configurado.');
  }

  const url = `${SUPABASE_URL}/rest/v1${pathName}`;
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  const response = await Promise.race([
    fetch(url, { ...options, headers }),
    timeoutMs(15000),
  ]);

  return response;
};

const loadAttendanceData = () => {
  try {
    if (!fs.existsSync(ATTENDANCE_FILE)) {
      fs.writeFileSync(ATTENDANCE_FILE, JSON.stringify({ students: {}, lastDailyEmailSentDate: '' }, null, 2));
    }
    const raw = fs.readFileSync(ATTENDANCE_FILE, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    return {
      students: parsed.students || {},
      lastDailyEmailSentDate: parsed.lastDailyEmailSentDate || '',
    };
  } catch (error) {
    console.error('Error leyendo attendance-data.json:', error);
    return { students: {}, lastDailyEmailSentDate: '' };
  }
};

const saveAttendanceData = (data) => {
  try {
    fs.writeFileSync(ATTENDANCE_FILE, JSON.stringify(data, null, 2));
  } catch (error) {
    console.error('Error guardando attendance-data.json:', error);
  }
};

const loadAuditLogs = () => {
  try {
    if (!fs.existsSync(AUDIT_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
    return Array.isArray(parsed.logs) ? parsed.logs : [];
  } catch (error) {
    console.error('Error leyendo audit-log-data.json:', error);
    return [];
  }
};

const saveAuditLog = async ({ actorName, action, entityType, entityId, studentName, details }) => {
  const now = new Date().toISOString();
  const log = {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    created_at: now,
    actor_name: String(actorName || '').trim() || 'Usuario no identificado',
    action: String(action || '').trim(),
    entity_type: String(entityType || '').trim(),
    entity_id: entityId ? String(entityId) : null,
    student_name: studentName ? String(studentName) : null,
    details: details && typeof details === 'object' ? details : {},
  };

  if (IS_SUPABASE_CONFIGURED) {
    try {
      const response = await supabaseFetch('/audit_logs', {
        method: 'POST',
        body: JSON.stringify([{
          actor_name: log.actor_name,
          action: log.action,
          entity_type: log.entity_type,
          entity_id: log.entity_id,
          student_name: log.student_name,
          details: log.details,
        }]),
        headers: { Prefer: 'return=representation' },
      });
      const saved = await response.json().catch(() => []);
      if (response.ok) return Array.isArray(saved) ? saved[0] : log;
      console.error('Error guardando audit_logs en Supabase:', saved);
    } catch (error) {
      console.error('Error guardando audit_logs en Supabase:', error);
    }
  }

  const logs = loadAuditLogs();
  logs.unshift(log);
  fs.writeFileSync(AUDIT_FILE, JSON.stringify({ logs: logs.slice(0, 500) }, null, 2));
  return log;
};

const normalizeStudentRecord = (row = {}, fallbackYear = 1) => {
  const year = Number(row.year ?? row.anio ?? row.ano ?? fallbackYear ?? 1);
  return {
    id: row.id ?? row.student_id ?? row.studentId ?? `student-${Date.now()}`,
    name: row.name || '',
    cedula: row.cedula || '',
    email: row.email || '',
    phone: row.phone || '',
    grades: row.grades || {},
    pendingSubjects: Array.isArray(row.pending_subjects)
      ? row.pending_subjects
      : Array.isArray(row.pendingSubjects) ? row.pendingSubjects : [],
    matterPendingSubjects: Array.isArray(row.matter_pending_subjects)
      ? row.matter_pending_subjects
      : Array.isArray(row.matterPendingSubjects) ? row.matterPendingSubjects : [],
    year,
    status: row.status || '',
    paymentStatus: row.payment_status || row.paymentStatus || 'no_pago',
    paidAmount: Number(row.paid_amount ?? row.paidAmount ?? 0),
    payments: row.payments || {},
    BoletaVisible: row.BoletaVisible || row.boleta_visible || 'NO',
    attendance: row.attendance || row.attendance_json || {},
    attendanceByDate: row.attendance_by_date || row.attendanceByDate || {},
    attendancePercentageOverrides: row.attendance_percentage_overrides || row.attendancePercentageOverrides || {},
  };
};

const hasGrades = (grades) => grades && typeof grades === 'object' && Object.keys(grades).length > 0;

const normalizeAttendancePercentageOverrides = (overrides) => {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return null;
  const entries = Object.entries(overrides);
  if (entries.length > 50) return null;
  const normalized = {};
  const validPeriods = new Set(['1er', '2do', '3er', 'total']);
  for (const [subjectId, values] of entries) {
    if (subjectId !== '__student__' && !/^[a-z0-9_-]{1,80}$/i.test(subjectId)) return null;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
    const periodEntries = Object.entries(values);
    if (periodEntries.some(([period]) => !validPeriods.has(period))) return null;
    normalized[subjectId] = {};
    for (const [period, value] of periodEntries) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
      normalized[subjectId][period] = Math.round(value * 10) / 10;
    }
  }
  return normalized;
};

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

const toSafeStudentPayload = (student = {}, dateOverride = null) => ({
  id: student.id,
  name: student.name || '',
  cedula: student.cedula || null,
  email: student.email || null,
  phone: student.phone || null,
  ...(hasGrades(student.grades) ? { grades: student.grades } : {}),
  pending_subjects: Array.isArray(student.pendingSubjects) ? student.pendingSubjects : [],
  matter_pending_subjects: Array.isArray(student.matterPendingSubjects) ? student.matterPendingSubjects : [],
  year: Number(student.year || 1),
  status: student.status || '',
  payment_status: student.paymentStatus || 'no_pago',
  paid_amount: Number(student.paidAmount ?? 0),
  payments: student.payments || {},
  BoletaVisible: student.BoletaVisible || 'NO',
  attendance: student.attendance || {},
  attendance_by_date: student.attendanceByDate || (dateOverride ? { [dateOverride]: {} } : {}),
});

const syncLocalStudent = (student) => {
  const data = loadAttendanceData();
  const id = String(student.id);
  const baseStudent = data.students[id] || { id, attendance: {}, attendanceByDate: {} };
  const item = { ...baseStudent, ...normalizeStudentRecord(student, Number(student.year || baseStudent.year || 1)) };
  if (!item.attendance) item.attendance = {};
  if (!item.attendanceByDate) item.attendanceByDate = {};
  data.students[id] = item;
  saveAttendanceData(data);
};

const upsertStudentToSupabase = async (student) => {
  const payload = [toSafeStudentPayload(student)];
  const response = await supabaseFetch('/students?on_conflict=id', {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
  });
  const result = await response.json().catch(() => []);
  if (!response.ok) {
    throw new Error(result.message || result.error || 'Supabase rechazó el estudiante.');
  }

  return Array.isArray(result) && result.length ? normalizeStudentRecord(result[0], Number(student.year || 1)) : normalizeStudentRecord(payload[0], Number(student.year || 1));
};

const patchStudentToSupabase = async (id, changes) => {
  const payload = { ...changes };
  if (payload.attendance !== undefined) payload.attendance = payload.attendance;
  if (payload.attendance_by_date !== undefined) payload.attendance_by_date = payload.attendance_by_date;

  const response = await supabaseFetch(`/students?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
    headers: { Prefer: 'return=representation' },
  });
  const result = await response.json().catch(() => []);
  if (!response.ok) {
    throw new Error(result.message || result.error || 'Supabase rechazó la actualización del estudiante.');
  }
  if (!Array.isArray(result) || !result.length) {
    throw new Error('Estudiante no encontrado en Supabase.');
  }
  return normalizeStudentRecord(result[0]);
};

const deleteStudentFromSupabase = async (id) => {
  const response = await supabaseFetch(`/students?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (response.status === 204) return { success: true };
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.message || result.error || 'Supabase rechazó la eliminación.');
  }
  return result;
};

const getStudentsFromSupabase = async (year, id, cedula, attendanceStartDate, attendanceEndDate) => {
  const filters = [];
  if (year) filters.push(`year=eq.${encodeURIComponent(String(year))}`);
  if (id) filters.push(`id=eq.${encodeURIComponent(String(id))}`);
  if (cedula) filters.push(`cedula=eq.${encodeURIComponent(String(cedula))}`);
  const query = filters.length ? `?${filters.join('&')}` : '';
  const response = await supabaseFetch(`/students${query}`);
  const result = await response.json().catch(() => []);
  if (!response.ok) {
    throw new Error(result.message || result.error || 'No se pudo consultar Supabase.');
  }
  const students = Array.isArray(result)
    ? result.map((row) => normalizeStudentRecord(row, Number(year || row.year || 1)))
    : [];
  if ((id || cedula) && students.length) {
    const attendanceFilters = [
      `student_id=in.(${students.map((student) => encodeURIComponent(String(student.id))).join(',')})`,
      'select=student_id,date,subject,status',
      'order=date.asc',
      'limit=1000',
    ];
    if (attendanceStartDate && attendanceEndDate) {
      attendanceFilters.push(
        `date=gte.${encodeURIComponent(attendanceStartDate)}`,
        `date=lte.${encodeURIComponent(attendanceEndDate)}`,
      );
    }
    const attendanceRows = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const attendanceResponse = await supabaseFetch(`/attendances?${attendanceFilters.join('&')}`, {
        headers: { Range: `${offset}-${offset + pageSize - 1}` },
      });
      const batch = await attendanceResponse.json().catch(() => []);
      if (!attendanceResponse.ok) {
        throw new Error(batch.message || batch.error || 'No se pudo consultar el historial de asistencia.');
      }
      if (!Array.isArray(batch)) throw new Error('Supabase devolvió un historial de asistencia inválido.');
      attendanceRows.push(...batch);
      if (batch.length < pageSize) break;
    }
    const studentsById = new Map(students.map((student) => [String(student.id), student]));
    attendanceRows.forEach((row) => {
      const student = studentsById.get(String(row.student_id));
      if (!student || !row.date || !row.subject) return;
      student.attendanceByDate[row.date] = student.attendanceByDate[row.date] || {};
      student.attendanceByDate[row.date][row.subject] = row.status;
    });
  }
  return students;
};

const writeAttendanceToSupabase = async ({ id, name, cedula, email, phone, year, subject, subjectLabel, status, date, teacherName }) => {
  const attendanceDate = date || new Date().toISOString().slice(0, 10);
  const studentPayload = {
    id,
    name,
    cedula: cedula || null,
    email: email || null,
    phone: phone || null,
    year: Number(year),
  };

  const studentResponse = await supabaseFetch('/students?on_conflict=id', {
    method: 'POST',
    body: JSON.stringify([studentPayload]),
    headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
  });
  const studentResult = await studentResponse.json().catch(() => []);
  if (!studentResponse.ok) {
    throw new Error(studentResult.message || studentResult.error || 'No se pudo guardar el estudiante en Supabase.');
  }

  const currentStudentResponse = await supabaseFetch(`/students?id=eq.${encodeURIComponent(id)}`);
  const currentStudents = await currentStudentResponse.json().catch(() => []);
  const currentStudent = Array.isArray(currentStudents) && currentStudents.length ? currentStudents[0] : {};
  const attendanceMap = currentStudent.attendance || {};
  const byDate = currentStudent.attendance_by_date || {};
  attendanceMap[subject] = { status, label: subjectLabel || subject };
  byDate[attendanceDate] = byDate[attendanceDate] || {};
  const markedAt = new Date().toISOString();
  byDate[attendanceDate][subject] = { status, time: markedAt, teacher: teacherName || '' };

  await supabaseFetch(`/students?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      attendance: attendanceMap,
      attendance_by_date: byDate,
    }),
    headers: { Prefer: 'return=representation' },
  });

  const query = `/attendances?student_id=eq.${encodeURIComponent(id)}&date=eq.${encodeURIComponent(attendanceDate)}&subject=eq.${encodeURIComponent(subject)}`;
  const existingResponse = await supabaseFetch(query);
  const existingRows = await existingResponse.json().catch(() => []);
  if (!existingResponse.ok) {
    throw new Error(existingRows.message || existingRows.error || 'No se pudo consultar la asistencia en Supabase.');
  }

  const attendanceRow = {
    student_id: id,
    date: attendanceDate,
    subject,
    subject_label: subjectLabel || subject,
    status,
    marked_at: markedAt,
    marked_by: teacherName || null,
  };

  if (Array.isArray(existingRows) && existingRows.length) {
    const updateResponse = await supabaseFetch(`/attendances?id=eq.${encodeURIComponent(existingRows[0].id)}`, {
      method: 'PATCH',
      body: JSON.stringify(attendanceRow),
      headers: { Prefer: 'return=representation' },
    });
    const updateResult = await updateResponse.json().catch(() => []);
    if (!updateResponse.ok) {
      throw new Error(updateResult.message || updateResult.error || 'No se pudo actualizar la asistencia en Supabase.');
    }
    return Array.isArray(updateResult) && updateResult.length ? updateResult[0] : updateResult;
  }

  const insertResponse = await supabaseFetch('/attendances', {
    method: 'POST',
    body: JSON.stringify([attendanceRow]),
    headers: { Prefer: 'return=representation' },
  });
  const insertResult = await insertResponse.json().catch(() => []);
  if (!insertResponse.ok) {
    throw new Error(insertResult.message || insertResult.error || 'No se pudo registrar la asistencia en Supabase.');
  }
  return Array.isArray(insertResult) && insertResult.length ? insertResult[0] : insertResult;
};

// Hora de envío diaria en Venezuela (por defecto 12:00)
const DAILY_SEND_HOUR = Number(process.env.DAILY_SEND_HOUR || 12);
const DAILY_SEND_MINUTE = Number(process.env.DAILY_SEND_MINUTE || 0);
const getNextNoonDelay = () => {
  const now = new Date();
  const nextSend = new Date(now);
  nextSend.setHours(DAILY_SEND_HOUR, DAILY_SEND_MINUTE, 0, 0);
  if (now >= nextSend) {
    nextSend.setDate(nextSend.getDate() + 1);
  }
  return nextSend - now;
};

const buildStudentAttendanceMessage = (student) => {
  const attendanceEntries = Object.entries(student.attendance || {});
  const rows = attendanceEntries.map(([subjectId, entry]) => {
    const label = typeof entry === 'object' ? (entry.label || subjectId) : subjectId;
    const savedStatus = typeof entry === 'object' ? entry.status : entry;
    const status = savedStatus === 'asistente' ? 'Asistió' : 'No asistió';
    return `- ${label}: ${status}`;
  });

  return `Estimado/a representante,

Aquí está el resumen diario de asistencia del estudiante ${student.name} para el ${student.year} año.

Materias:
${rows.join('\n')}

Este correo se envía automáticamente a las ${DAILY_SEND_HOUR}:${String(DAILY_SEND_MINUTE).padStart(2,'0')} hora de Venezuela con la asistencia registrada hasta ese momento.

Saludos cordiales,
Sistema de Gestión del U.E.P Instituto Libertad Sede Petare`;
};

const sendEmailToStudent = async (student) => {
  if (!GMAIL_USER || !GMAIL_PASS) {
    console.warn('No se ha configurado Gmail en el servidor. No se envía correo.');
    return;
  }
  if (!student.email) return;
  if (!student.attendance || !Object.keys(student.attendance).length) return;

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_PASS,
    },
  });

  const mailOptions = {
    from: `"Sistema Escolar" <${EMAIL_FROM}>`,
    to: student.email,
    subject: `✅ Resumen diario de asistencia: ${student.name}`,
    text: buildStudentAttendanceMessage(student),
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log(`Correo diario enviado a ${student.email}: ${info.messageId}`);
  } catch (error) {
    console.error(`Error enviando correo diario a ${student.email}:`, error);
  }
};

const sendDailyAttendanceEmails = async () => {
  const data = loadAttendanceData();
  const today = new Date().toISOString().slice(0, 10);
  if (data.lastDailyEmailSentDate === today) {
    console.log('El resumen diario ya se envió hoy.');
    return;
  }

  const students = Object.values(data.students).filter((student) => student.email && student.attendance && Object.keys(student.attendance).length);
  if (!students.length) {
    console.log('No hay estudiantes con asistencia registrada para enviar.');
    return;
  }

  for (const student of students) {
    await sendEmailToStudent(student);
  }

  data.lastDailyEmailSentDate = today;
  saveAttendanceData(data);
  console.log('Resumen diario enviado y fecha registrada:', today);
};

const scheduleDailyAttendanceEmails = () => {
  const delay = getNextNoonDelay();
  const minutes = Math.round(delay / 1000 / 60);
  console.log(`Próximo envío diario programado en ${minutes} minutos (a las ${DAILY_SEND_HOUR}:${String(DAILY_SEND_MINUTE).padStart(2,'0')}).`);
  setTimeout(async () => {
    await sendDailyAttendanceEmails();
    scheduleDailyAttendanceEmails();
  }, delay);
};

if (!GMAIL_USER || !GMAIL_PASS) {
  console.warn('WARNING: Falta GMAIL_USER o GMAIL_PASS en el archivo .env');
}

if (IS_SUPABASE_CONFIGURED) {
  console.log('Supabase conectado. La app usará la base de datos de Supabase y mantendrá respaldo local.');
} else {
  console.log('Supabase no configurado. La app continúa con respaldo local en attendance-data.json.');
}

// Función auxiliar para sanitizar cadenas de texto (limpia espacios y caracteres peligrosos)
const sanitizeText = (val, maxLen = 150) => {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[<>]/g, '') // Elimina < y > para neutralizar tags HTML/JS
    .trim()
    .slice(0, maxLen);
};

app.use(cors());
// Protección para evitar servir archivos ocultos como .env de forma estática
app.use((req, res, next) => {
  if (req.path.startsWith('/.') || req.path.includes('.env')) {
    return res.status(403).send('Acceso denegado');
  }
  next();
});
app.use(express.json());
app.post('/api/auth/login', handleLogin);
app.post('/api/auth/refresh', handleRefresh);
app.post('/api/auth/logout', handleLogout);
const academicMaterialsHandler = require('./academic-material-service');
const cronDailyEmailsHandler = require('./cron-daily-emails');
app.get('/api/cron-daily-emails', cronDailyEmailsHandler);
app.post('/api/cron-daily-emails', requireTeacherSession, cronDailyEmailsHandler);
app.use('/api/students', async (req, res, next) => {
  if (req.query.resource === 'academic-materials') {
    return academicMaterialsHandler(req, res);
  }
  const isPublicStudentLookup = req.method === 'GET' && (req.query.id || req.query.cedula);
  if (isPublicStudentLookup && !req.headers.authorization) return next();
  return requireTeacherSession(req, res, next);
});
app.use([
  '/api/attendance',
  '/api/sync-state',
  '/api/send-daily-emails',
  '/api/send-whatsapp',
  '/api/send-email',
], (req, res, next) => {
  if (req.baseUrl === '/api/attendance' && req.method === 'PATCH') return next();
  return requireTeacherSession(req, res, next);
});
app.patch('/api/attendance', require('./api/attendance'));
app.get('/api/audit-logs', requireTeacherSession, async (req, res) => {
  if (IS_SUPABASE_CONFIGURED) {
    try {
      const response = await supabaseFetch('/audit_logs?select=id,created_at,actor_name,action,entity_type,entity_id,student_name,details&order=created_at.desc&limit=500');
      const result = await response.json().catch(() => []);
      if (!response.ok) throw new Error(result.message || result.error || 'No se pudo consultar la bitácora.');
      return res.json({ logs: Array.isArray(result) ? result : [] });
    } catch (error) {
      return res.status(500).json({ error: error.message || 'No se pudo consultar la bitácora.' });
    }
  }
  return res.json({ logs: loadAuditLogs() });
});
app.post('/api/audit-logs', requireTeacherSession, async (req, res) => {
  const body = req.body || {};
  if (!body.actorName || !body.action || !body.entityType) {
    return res.status(400).json({ error: 'Falta actor, acción o tipo de entidad.' });
  }
  try {
    const log = await saveAuditLog({
      actorName: body.actorName,
      action: body.action,
      entityType: body.entityType,
      entityId: body.entityId,
      studentName: body.studentName,
      details: body.details,
    });
    return res.status(201).json({ log });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'No se pudo guardar el registro de cambios.' });
  }
});
app.use(express.static(path.join(__dirname)));

app.get('/api/students', async (req, res) => {
  try {
    const { attendanceStartDate, attendanceEndDate } = req.query;
    const isValidDate = (date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
    if ((attendanceStartDate && !isValidDate(attendanceStartDate))
      || (attendanceEndDate && !isValidDate(attendanceEndDate))) {
      return res.status(400).json({ error: 'El rango de fechas de asistencia no es válido.' });
    }
    if (IS_SUPABASE_CONFIGURED) {
      const students = await getStudentsFromSupabase(
        req.query.year,
        req.query.id,
        req.query.cedula,
        attendanceStartDate,
        attendanceEndDate,
      );
      return res.json(students);
    }

    const data = loadAttendanceData();
    const year = req.query.year;
    const id = req.query.id;
    const cedula = req.query.cedula;
    const students = Object.values(data.students).filter((student) => (
      (!year || String(student.year) === String(year))
      && (!id || String(student.id) === String(id))
      && (!cedula || String(student.cedula) === String(cedula))
    ));
    return res.json(students);
  } catch (error) {
    console.error('Error cargando estudiantes:', error);
    return res.status(500).json({ error: error.message || 'No se pudo cargar la lista de estudiantes.' });
  }
});

app.post('/api/students', async (req, res) => {
  const {
    id, name, cedula, email, phone, year, BoletaVisible, paymentStatus, paidAmount, payments, grades, pendingSubjects,
    matterPendingSubjects,
  } = req.body || {};
  if (!name || !year) {
    return res.status(400).json({ error: 'Falta nombre o año.' });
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

  try {
    const student = {
      id: sanitizeText(id || `student-${Date.now()}`, 60),
      name: sanitizeText(name, 120),
      cedula: sanitizeText(cedula || '', 25),
      email: sanitizeText(email || '', 100),
      phone: sanitizeText(phone || '', 30),
      year: Number(year),
      BoletaVisible: BoletaVisible === 'SI' ? 'SI' : 'NO',
      paymentStatus: paymentStatus || 'no_pago',
      paidAmount: Number(paidAmount || 0),
      payments: payments || {},
      ...(hasGrades(grades) ? { grades } : {}),
      pendingSubjects: normalizedPendingSubjects,
      matterPendingSubjects: normalizedMatterPendingSubjects,
      attendance: {},
      attendanceByDate: {},
    };

    if (IS_SUPABASE_CONFIGURED) {
      const savedStudent = await upsertStudentToSupabase(student);
      syncLocalStudent(savedStudent);
      await saveAuditLog({
        actorName: req.body.actorName,
        action: 'Agregó estudiante',
        entityType: 'student',
        entityId: savedStudent.id,
        studentName: savedStudent.name,
        details: { year: savedStudent.year, cedula: savedStudent.cedula || '' },
      });
      return res.status(201).json(savedStudent);
    }

    const data = loadAttendanceData();
    const studentId = student.id;
    const existing = data.students[studentId] || { id: studentId, attendance: {}, attendanceByDate: {} };
    const merged = { ...existing, ...student };
    data.students[studentId] = merged;
    saveAttendanceData(data);
    await saveAuditLog({
      actorName: req.body.actorName,
      action: 'Agregó estudiante',
      entityType: 'student',
      entityId: studentId,
      studentName: student.name,
      details: { year: student.year, cedula: student.cedula || '' },
    });
    return res.status(201).json(merged);
  } catch (error) {
    console.error('Error guardando estudiante:', error);
    return res.status(500).json({ error: error.message || 'No se pudo guardar el estudiante.' });
  }
});

app.patch('/api/students', async (req, res) => {
  const {
    id, name, cedula, email, phone, year, BoletaVisible, payments, paymentStatus, paidAmount, grades, pendingSubjects,
    matterPendingSubjects, attendancePercentageOverrides,
  } = req.body || {};
  if (!id) {
    return res.status(400).json({ error: 'Falta id del estudiante.' });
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
  const hasPercentageOverrides = Object.prototype.hasOwnProperty.call(req.body || {}, 'attendancePercentageOverrides');
  const isAdminReportCardEdit = req.body?.reportCardEdit === true;
  if (isAdminReportCardEdit && !canEditAdminReportCards(req.authProfile)) {
    return res.status(403).json({ error: 'No tienes permiso para editar esta boleta.' });
  }
  if (hasPercentageOverrides && !isAdminReportCardEdit && !canEditAttendancePercentages(req.authProfile)) {
    return res.status(403).json({ error: 'No tienes permiso para editar los porcentajes de asistencia.' });
  }
  const normalizedPercentageOverrides = hasPercentageOverrides
    ? normalizeAttendancePercentageOverrides(attendancePercentageOverrides)
    : undefined;
  if (hasPercentageOverrides && !normalizedPercentageOverrides) {
    return res.status(400).json({ error: 'Los porcentajes deben ser valores entre 0 y 100, organizados por materia y lapso.' });
  }

  try {
    let previousStudent = null;
    if (IS_SUPABASE_CONFIGURED) {
      const found = await getStudentsFromSupabase(undefined, id);
      previousStudent = found[0] || null;
    } else {
      previousStudent = loadAttendanceData().students[id] || null;
    }
    if (hasPercentageOverrides && !isAdminReportCardEdit
      && String(previousStudent?.cedula || '').replace(/\D/g, '') !== '36704008') {
      return res.status(403).json({ error: 'La edición manual solo está habilitada para la estudiante autorizada.' });
    }
    const changes = {
      name: name !== undefined ? sanitizeText(name, 120) : undefined,
      cedula: cedula !== undefined ? sanitizeText(cedula, 25) : undefined,
      email: email !== undefined ? sanitizeText(email, 100) : undefined,
      phone: phone !== undefined ? sanitizeText(phone, 30) : undefined,
      year: year === undefined ? undefined : Number(year),
      BoletaVisible,
      payments,
      ...(hasGrades(grades) ? { grades } : {}),
      ...(normalizedPercentageOverrides === undefined
        ? {}
        : { attendance_percentage_overrides: normalizedPercentageOverrides }),
      pending_subjects: normalizedPendingSubjects,
      matter_pending_subjects: normalizedMatterPendingSubjects,
      payment_status: paymentStatus,
      paid_amount: paidAmount === undefined ? undefined : Number(paidAmount),
    };

    if (req.body && typeof req.body === 'object' && req.body.attendance !== undefined) {
      changes.attendance = req.body.attendance;
    }
    if (req.body && typeof req.body === 'object' && req.body.attendanceByDate !== undefined) {
      changes.attendance_by_date = req.body.attendanceByDate;
    }

    Object.keys(changes).forEach((key) => {
      if (changes[key] === undefined) delete changes[key];
    });

    if (IS_SUPABASE_CONFIGURED) {
      const updated = await patchStudentToSupabase(id, changes);
      syncLocalStudent(updated);
      await saveAuditLog({
        actorName: req.body.actorName,
        action: 'Modificó datos del estudiante',
        entityType: 'student',
        entityId: id,
        studentName: updated.name || previousStudent?.name || name || '',
        details: { campos_modificados: Object.keys(changes), antes: previousStudent || {}, despues: updated },
      });
      return res.json(updated);
    }

    const data = loadAttendanceData();
    const student = data.students[id];
    if (!student) {
      return res.status(404).json({ error: 'Estudiante no encontrado.' });
    }
    if (name !== undefined) student.name = name;
    if (cedula !== undefined) student.cedula = cedula;
    if (email !== undefined) student.email = email;
    if (phone !== undefined) student.phone = phone;
    if (year !== undefined) student.year = Number(year);
    if (BoletaVisible !== undefined) student.BoletaVisible = BoletaVisible;
    if (payments !== undefined) student.payments = payments;
    if (hasGrades(grades)) student.grades = grades;
    if (normalizedPendingSubjects !== undefined) student.pendingSubjects = normalizedPendingSubjects;
    if (normalizedMatterPendingSubjects !== undefined) student.matterPendingSubjects = normalizedMatterPendingSubjects;
    if (paymentStatus !== undefined) student.paymentStatus = paymentStatus;
    if (paidAmount !== undefined) student.paidAmount = paidAmount;
    if (normalizedPercentageOverrides !== undefined) {
      student.attendancePercentageOverrides = normalizedPercentageOverrides;
    }
    data.students[id] = student;
    saveAttendanceData(data);
    await saveAuditLog({
      actorName: req.body.actorName,
      action: 'Modificó datos del estudiante',
      entityType: 'student',
      entityId: id,
      studentName: student.name || previousStudent?.name || '',
      details: { campos_modificados: Object.keys(changes), antes: previousStudent || {}, despues: student },
    });
    return res.json(student);
  } catch (error) {
    console.error('Error actualizando estudiante:', error);
    return res.status(500).json({ error: error.message || 'No se pudo actualizar el estudiante.' });
  }
});

app.delete('/api/students', async (req, res) => {
  const id = req.query.id || req.body?.id;
  if (!id) {
    return res.status(400).json({ error: 'Falta id del estudiante.' });
  }

  try {
    let deletedStudent = null;
    if (IS_SUPABASE_CONFIGURED) {
      const found = await getStudentsFromSupabase(undefined, id);
      deletedStudent = found[0] || null;
    } else {
      deletedStudent = loadAttendanceData().students[id] || null;
    }
    if (IS_SUPABASE_CONFIGURED) {
      const result = await deleteStudentFromSupabase(id);
      const data = loadAttendanceData();
      delete data.students[id];
      saveAttendanceData(data);
      await saveAuditLog({
        actorName: req.body?.actorName || req.query.actorName,
        action: 'Eliminó estudiante',
        entityType: 'student',
        entityId: id,
        studentName: deletedStudent?.name || '',
        details: { datos_eliminados: deletedStudent || { id } },
      });
      return res.json({ success: true, id, ...result });
    }

    const data = loadAttendanceData();
    if (!data.students[id]) {
      return res.status(404).json({ error: 'Estudiante no encontrado.' });
    }
    deletedStudent = data.students[id];
    delete data.students[id];
    saveAttendanceData(data);
    await saveAuditLog({
      actorName: req.body?.actorName || req.query.actorName,
      action: 'Eliminó estudiante',
      entityType: 'student',
      entityId: id,
      studentName: deletedStudent.name || '',
      details: { datos_eliminados: deletedStudent },
    });
    return res.json({ success: true, id });
  } catch (error) {
    console.error('Error eliminando estudiante:', error);
    return res.status(500).json({ error: error.message || 'No se pudo eliminar el estudiante.' });
  }
});

app.get('/api/sync-state', async (req, res) => {
  try {
    const students = IS_SUPABASE_CONFIGURED
      ? await getStudentsFromSupabase()
      : Object.values(loadAttendanceData().students);
    const years = {};
    students.forEach((student) => {
      const year = Number(student.year || 1);
      if (!years[year]) years[year] = { students: [] };
      years[year].students.push(student);
    });
    res.json({ years, boletaVisibleState: 'NO' });
  } catch (error) {
    console.error('Error cargando estado de sincronización:', error);
    res.status(500).json({ error: error.message || 'No se pudo consultar el estado.' });
  }
});

app.post('/api/attendance', async (req, res) => {
  const { id, name, cedula, email, phone, year, subject, subjectLabel, status, date, teacherName } = req.body || {};
  if (!id || !name || !email || !year || !subject || !status) {
    return res.status(400).json({ error: 'Falta id, nombre, correo, año, materia o estado.' });
  }

  try {
    const attendanceDate = date || new Date().toISOString().slice(0, 10);
    const localData = loadAttendanceData();
    const previousLocalStudent = localData.students[id] || null;
    const previousStatus = previousLocalStudent?.attendanceByDate?.[attendanceDate]?.[subject]?.status
      || previousLocalStudent?.attendance?.[subject]?.status
      || null;
    const student = {
      id,
      name,
      cedula: cedula || '',
      email,
      phone: phone || '',
      year: Number(year),
      attendance: { [subject]: { status, label: subjectLabel || subject } },
      attendanceByDate: {
        [attendanceDate]: { [subject]: status },
      },
    };

    if (IS_SUPABASE_CONFIGURED) {
      const attendanceRecord = await writeAttendanceToSupabase({
        id, name, cedula, email, phone, year, subject, subjectLabel, status, date: attendanceDate, teacherName,
      });
      const data = loadAttendanceData();
      const currentStudent = data.students[id] || { id, attendance: {}, attendanceByDate: {} };
      currentStudent.name = name;
      currentStudent.email = email;
      currentStudent.phone = phone || '';
      currentStudent.year = Number(year);
      currentStudent.attendance = currentStudent.attendance || {};
      currentStudent.attendance[subject] = { status, label: subjectLabel || subject };
      currentStudent.attendanceByDate = currentStudent.attendanceByDate || {};
      currentStudent.attendanceByDate[attendanceDate] = currentStudent.attendanceByDate[attendanceDate] || {};
      currentStudent.attendanceByDate[attendanceDate][subject] = {
        status,
        time: attendanceRecord?.marked_at || new Date().toISOString(),
        teacher: teacherName || '',
      };
      data.students[id] = currentStudent;
      saveAttendanceData(data);
      await saveAuditLog({
        actorName: teacherName,
        action: 'Cambió estado de asistencia',
        entityType: 'attendance',
        entityId: String(id),
        studentName: name,
        details: {
          fecha: attendanceDate,
          materia: subjectLabel || subject,
          antes: previousStatus || 'Sin registro',
          despues: status,
        },
      });

      return res.json({ ...currentStudent, success: true, attendanceTime: attendanceRecord?.marked_at });
    }

    const data = loadAttendanceData();
    const currentStudent = data.students[id] || { id, name, email, phone: phone || '', year: Number(year), attendance: {} };
    currentStudent.name = name;
    currentStudent.cedula = cedula || currentStudent.cedula || '';
    currentStudent.email = email;
    currentStudent.phone = phone || currentStudent.phone || '';
    currentStudent.year = Number(year);
    currentStudent.attendance = currentStudent.attendance || {};
    currentStudent.attendance[subject] = { status, label: subjectLabel || subject };
    currentStudent.attendanceByDate = currentStudent.attendanceByDate || {};
    currentStudent.attendanceByDate[attendanceDate] = currentStudent.attendanceByDate[attendanceDate] || {};
    const attendanceTime = new Date().toISOString();
    currentStudent.attendanceByDate[attendanceDate][subject] = {
      status,
      time: attendanceTime,
      teacher: teacherName || '',
    };
    data.students[id] = currentStudent;
    saveAttendanceData(data);
    await saveAuditLog({
      actorName: teacherName,
      action: 'Cambió estado de asistencia',
      entityType: 'attendance',
      entityId: String(id),
      studentName: name,
      details: {
        fecha: attendanceDate,
        materia: subjectLabel || subject,
        antes: previousStatus || 'Sin registro',
        despues: status,
      },
    });

    return res.json({ ...currentStudent, success: true, attendanceTime });
  } catch (error) {
    console.error('Error guardando asistencia:', error);
    return res.status(500).json({ error: error.message || 'No se pudo guardar la asistencia.' });
  }
});

app.get('/api/attendance', async (req, res) => {
  const { startDate, endDate } = req.query;
  const isValidDate = (date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);
  if ((startDate && !isValidDate(startDate)) || (endDate && !isValidDate(endDate))) {
    return res.status(400).json({ error: 'El rango de fechas de asistencia no es válido.' });
  }
  if (startDate && endDate && startDate > endDate) {
    return res.status(400).json({ error: 'La fecha inicial no puede ser posterior a la fecha final.' });
  }

  try {
    if (IS_SUPABASE_CONFIGURED) {
      const dateFilters = [
        'select=student_id,date,subject,subject_label,status,marked_at,marked_by,created_at,email_sent_at,last_email_sent_at',
        'order=date.desc,marked_at.desc',
      ];
      if (startDate) dateFilters.push(`date=gte.${encodeURIComponent(startDate)}`);
      if (endDate) dateFilters.push(`date=lte.${encodeURIComponent(endDate)}`);
      const attendanceRows = [];
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const response = await supabaseFetch(`/attendances?${dateFilters.join('&')}`, {
          headers: { Range: `${offset}-${offset + pageSize - 1}` },
        });
        const batch = await response.json().catch(() => []);
        if (!response.ok) throw new Error(batch.message || batch.error || 'No se pudo consultar el historial de asistencia.');
        if (!Array.isArray(batch)) throw new Error('Supabase devolvió un historial de asistencia inválido.');
        attendanceRows.push(...batch);
        if (batch.length < pageSize) break;
      }

      const studentsResponse = await supabaseFetch('/students?select=id,name,year,cedula');
      const students = await studentsResponse.json().catch(() => []);
      if (!studentsResponse.ok) throw new Error(students.message || students.error || 'No se pudieron consultar los estudiantes.');
      if (!Array.isArray(students)) throw new Error('Supabase devolvió una lista de estudiantes inválida.');
      const studentsById = new Map(students.map((student) => [String(student.id), student]));
      return res.json({
        attendances: attendanceRows.map((record) => {
          const student = studentsById.get(String(record.student_id));
          return {
            ...record,
            marked_at: record.marked_at || record.created_at || null,
            student_name: student?.name || 'Estudiante no encontrado',
            year: student?.year ?? null,
            cedula: student?.cedula || '',
          };
        }),
      });
    }

    const data = loadAttendanceData();
    const attendances = Object.values(data.students).flatMap((student) => (
      Object.entries(student.attendanceByDate || {}).flatMap(([date, subjects]) => (
        (!startDate || date >= startDate) && (!endDate || date <= endDate)
          ? Object.entries(subjects || {}).map(([subject, savedEntry]) => {
            const entry = savedEntry && typeof savedEntry === 'object'
              ? savedEntry
              : { status: savedEntry };
            return {
              student_id: student.id,
              student_name: student.name || 'Estudiante no encontrado',
              cedula: student.cedula || '',
              year: student.year ?? null,
              date,
              subject,
              subject_label: entry.label || subject,
              status: entry.status,
              marked_at: entry.time || null,
              marked_by: entry.teacher || null,
              email_sent_at: entry.emailSentAt || null,
              last_email_sent_at: entry.lastEmailSentAt || null,
            };
          })
          : []
      ))
    ));
    return res.json({ attendances });
  } catch (error) {
    console.error('Error consultando historial de asistencia:', error);
    return res.status(500).json({ error: error.message || 'No se pudo consultar el historial de asistencia.' });
  }
});

app.post('/api/send-daily-emails', async (req, res) => {
  try {
    await sendDailyAttendanceEmails();
    res.json({ success: true, message: 'Envio diario ejecutado.' });
  } catch (error) {
    console.error('Error forzando envío diario:', error);
    res.status(500).json({ error: 'No se pudo ejecutar el envío diario.' });
  }
});

app.post('/api/send-whatsapp', async (req, res) => {
  const { to, message } = req.body;

  if (!to || !message) {
    return res.status(400).json({ error: 'Falta el número de destino o el mensaje.' });
  }

  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) {
    return res.status(500).json({ error: 'No se ha configurado WhatsApp Business API en el servidor.' });
  }

  try {
    const response = await axios.post(
      `https://graph.facebook.com/v17.0/${PHONE_NUMBER_ID}/messages`,
      {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: message },
      },
      {
        headers: {
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
      }
    );

    return res.json({ success: true, data: response.data });
  } catch (error) {
    console.error('Error enviando WhatsApp:', error.response?.data || error.message);
    return res.status(500).json({ error: 'Error enviando el mensaje por WhatsApp.' });
  }
});

app.post('/api/builderbot-messages', (req, res) => require('./builderbot-handler')(req, res));

app.post('/api/send-email', async (req, res) => {
  const { to, subject, message, fromName } = req.body;

  if (!to || !subject || !message) {
    return res.status(400).json({ error: 'Falta destinatario, asunto o mensaje.' });
  }

  if (!GMAIL_USER || !GMAIL_PASS) {
    return res.status(500).json({ error: 'No se ha configurado Gmail en el servidor.' });
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_PASS,
    },
  });

  try {
    const info = await transporter.sendMail({
      from: `"${fromName || 'Sistema Escolar'}" <${EMAIL_FROM}>`,
      to,
      subject,
      text: message,
    });

    return res.json({ success: true, data: info });
  } catch (error) {
    console.error('Error enviando correo:', error);
    return res.status(500).json({ error: error.message || 'Error al enviar el correo.', details: error.toString() });
  }
});

const server = app.listen(PORT, () => {
  console.log(`Servidor iniciado en http://localhost:${PORT}`);
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Error: el puerto ${PORT} ya está en uso. Cierra el proceso que usa el puerto o cambia PORT en .env.`);
    process.exit(1);
  }
  console.error('Error en el servidor:', error);
});

scheduleDailyAttendanceEmails();
