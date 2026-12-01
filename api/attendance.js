const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const { authenticateRequest, canEditAttendancePercentages } = require('../auth-service');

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

const isValidDate = (date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date);

const isValidAttendanceDate = (date) => {
  if (!isValidDate(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

const updateStudentAttendanceRecords = async (req, res) => {
  const body = await parseBody(req);
  const { id, records, actorName } = body || {};
  if (!id || !Array.isArray(records) || !records.length || records.length > 500) {
    return res.status(400).json({ error: 'Indica el estudiante y los registros que deseas actualizar.' });
  }
  if (!canEditAttendancePercentages(req.authProfile)) {
    return res.status(403).json({ error: 'No tienes permiso para editar las asistencias de esta boleta.' });
  }

  const periods = new Set(['1er', '2do', '3er']);
  const recordKeys = new Set();
  const normalizedRecords = [];
  for (const record of records) {
    if (!record || !isValidAttendanceDate(record.date)
      || typeof record.subject !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(record.subject)
      || !periods.has(record.period)
      || !['asistente', 'inasistente'].includes(record.status)) {
      return res.status(400).json({ error: 'Uno o más registros de asistencia no son válidos.' });
    }
    const key = `${record.date}|${record.subject}`;
    if (recordKeys.has(key)) return res.status(400).json({ error: 'No se pueden repetir registros de asistencia.' });
    recordKeys.add(key);
    normalizedRecords.push({
      date: record.date,
      subject: record.subject,
      period: record.period,
      status: record.status,
    });
  }

  const studentResponse = await supabaseFetch(
    `/students?id=eq.${encodeURIComponent(String(id))}&select=*`,
  );
  const students = await studentResponse.json().catch(() => []);
  if (!studentResponse.ok) {
    throw new Error(students.message || students.error || 'No se pudo verificar la estudiante.');
  }
  const student = Array.isArray(students) ? students[0] : null;
  if (!student) return res.status(404).json({ error: 'Estudiante no encontrado en Supabase.' });
  if (String(student.cedula || '').replace(/\D/g, '') !== '36704008') {
    return res.status(403).json({ error: 'La edición de asistencias solo está habilitada para la estudiante autorizada.' });
  }

  const dates = [...new Set(normalizedRecords.map((record) => record.date))];
  const attendanceResponse = await supabaseFetch(
    `/attendances?student_id=eq.${encodeURIComponent(String(id))}&date=in.(${dates.map(encodeURIComponent).join(',')})&select=id,date,subject,status,subject_label`,
  );
  const attendanceRows = await attendanceResponse.json().catch(() => []);
  if (!attendanceResponse.ok) {
    throw new Error(attendanceRows.message || attendanceRows.error || 'No se pudieron consultar las asistencias originales.');
  }
  if (!Array.isArray(attendanceRows)) {
    throw new Error('Supabase devolvió registros de asistencia inválidos.');
  }

  const rowsByKey = new Map(attendanceRows.map((row) => [`${row.date}|${row.subject}`, row]));
  const edits = normalizedRecords.map((record) => ({
    ...record,
    original: rowsByKey.get(`${record.date}|${record.subject}`),
  }));
  if (edits.some((record) => !record.original)) {
    return res.status(404).json({ error: 'No se encontró uno de los registros originales. Recarga la boleta.' });
  }

  const editorName = String(req.authProfile?.display_name || actorName || 'Personal autorizado').trim();
  const updatedRecords = [];
  for (const record of edits) {
    if (record.original.status === record.status) continue;
    const updateResponse = await supabaseFetch(
      `/attendances?id=eq.${encodeURIComponent(String(record.original.id))}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          status: record.status,
          marked_at: new Date().toISOString(),
          marked_by: editorName,
        }),
      },
    );
    const updated = await updateResponse.json().catch(() => []);
    if (!updateResponse.ok) {
      return res.status(502).json({
        error: `No se pudieron guardar todas las asistencias. Se actualizaron ${updatedRecords.length}; recarga la boleta para verificar.`,
        updatedRecords,
      });
    }
    updatedRecords.push({
      date: record.date,
      subject: record.subject,
      period: record.period,
      status: record.status,
      previousStatus: record.original.status,
    });
  }

  if (!updatedRecords.length) return res.status(200).json({ success: true, records: [] });

  const attendanceByDate = student.attendance_by_date || {};
  const attendance = student.attendance || {};
  updatedRecords.forEach((record) => {
    attendanceByDate[record.date] = attendanceByDate[record.date] || {};
    const previous = attendanceByDate[record.date][record.subject];
    attendanceByDate[record.date][record.subject] = {
      ...(previous && typeof previous === 'object' ? previous : {}),
      status: record.status,
      time: new Date().toISOString(),
      teacher: editorName,
    };
    attendance[record.subject] = {
      status: record.status,
      label: rowsByKey.get(`${record.date}|${record.subject}`)?.subject_label || record.subject,
    };
  });

  const changes = { attendance_by_date: attendanceByDate, attendance };
  const percentageOverrides = student.attendance_percentage_overrides;
  if (percentageOverrides && typeof percentageOverrides === 'object' && !Array.isArray(percentageOverrides)) {
    const cleanedOverrides = JSON.parse(JSON.stringify(percentageOverrides));
    updatedRecords.forEach((record) => {
      if (cleanedOverrides[record.subject]) {
        delete cleanedOverrides[record.subject][record.period];
        delete cleanedOverrides[record.subject].total;
        if (!Object.keys(cleanedOverrides[record.subject]).length) delete cleanedOverrides[record.subject];
      }
      if (cleanedOverrides.__student__) {
        delete cleanedOverrides.__student__[record.period];
        delete cleanedOverrides.__student__.total;
        if (!Object.keys(cleanedOverrides.__student__).length) delete cleanedOverrides.__student__;
      }
    });
    changes.attendance_percentage_overrides = cleanedOverrides;
  }

  const studentUpdate = await supabaseFetch(
    `/students?id=eq.${encodeURIComponent(String(id))}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(changes),
    },
  );
  const updatedStudent = await studentUpdate.json().catch(() => []);
  if (!studentUpdate.ok) {
    return res.status(502).json({
      error: 'Las asistencias se actualizaron, pero no se pudo sincronizar el resumen del estudiante. Recarga la boleta.',
      updatedRecords,
    });
  }

  await saveAuditLog({
    actorName: editorName,
    action: 'Editó asistencias desde la boleta',
    entityType: 'attendance',
    entityId: String(id),
    studentName: student.name,
    details: {
      registros: updatedRecords.map(({ date, subject, previousStatus, status }) => ({
        fecha: date,
        materia: subject,
        antes: previousStatus,
        despues: status,
      })),
    },
  });

  return res.status(200).json({
    success: true,
    records: updatedRecords,
    student: Array.isArray(updatedStudent) ? updatedStudent[0] : updatedStudent,
  });
};

const listAttendanceHistory = async (req, res) => {
  const { startDate, endDate } = req.query || {};
  if ((startDate && !isValidDate(startDate)) || (endDate && !isValidDate(endDate))) {
    return res.status(400).json({ error: 'El rango de fechas de asistencia no es válido.' });
  }
  if (startDate && endDate && startDate > endDate) {
    return res.status(400).json({ error: 'La fecha inicial no puede ser posterior a la fecha final.' });
  }

  const filters = [
    'select=student_id,date,subject,subject_label,status,marked_at,marked_by,created_at,email_sent_at,last_email_sent_at',
    'order=date.desc,marked_at.desc',
  ];
  if (startDate) filters.push(`date=gte.${encodeURIComponent(startDate)}`);
  if (endDate) filters.push(`date=lte.${encodeURIComponent(endDate)}`);

  const records = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const response = await supabaseFetch(`/attendances?${filters.join('&')}`, {
      headers: { Range: `${offset}-${offset + pageSize - 1}` },
    });
    const rows = await response.json().catch(() => []);
    if (!response.ok) {
      throw new Error(rows.message || rows.error || 'No se pudo consultar el historial de asistencia.');
    }
    if (!Array.isArray(rows)) throw new Error('Supabase devolvió un historial de asistencia inválido.');
    records.push(...rows);
    if (rows.length < pageSize) break;
  }

  if (!records.length) return res.status(200).json({ attendances: [] });

  const studentsResponse = await supabaseFetch('/students?select=id,name,year,cedula');
  const students = await studentsResponse.json().catch(() => []);
  if (!studentsResponse.ok) {
    throw new Error(students.message || students.error || 'No se pudieron consultar los estudiantes.');
  }
  if (!Array.isArray(students)) throw new Error('Supabase devolvió una lista de estudiantes inválida.');
  const studentsById = new Map(students.map((student) => [String(student.id), student]));

  return res.status(200).json({
    attendances: records.map((record) => {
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
};

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    req.authProfile = auth.profile;
  } catch (error) {
    console.error('Attendance API session validation error:', error);
    return res.status(500).json({ error: 'No se pudo validar la sesión.' });
  }

  if (req.method === 'GET') {
    try {
      return await listAttendanceHistory(req, res);
    } catch (error) {
      console.error('attendance history API error:', error);
      return res.status(500).json({ error: error.message || 'No se pudo consultar el historial de asistencia.' });
    }
  }

  if (req.method === 'PATCH') {
    if (!SUPABASE_URL || !SUPABASE_KEY) {
      return res.status(500).json({ error: 'Falta SUPABASE_URL o SUPABASE_KEY en Vercel.' });
    }
    try {
      return await updateStudentAttendanceRecords(req, res);
    } catch (error) {
      console.error('attendance record update API error:', error);
      return res.status(500).json({ error: error.message || 'No se pudieron actualizar las asistencias.' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed', allowed: ['GET', 'POST', 'PATCH'] });
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({ error: 'Falta SUPABASE_URL o SUPABASE_KEY en Vercel.' });
  }

  try {
    const body = await parseBody(req);
    const { id, name, cedula, email, phone, year, subject, subjectLabel, status, date, teacherName } = body || {};

    if (!id || !name || !email || !year || !subject || !status) {
      return res.status(400).json({ error: 'Falta id, nombre, correo, año, materia o estado.' });
    }

    const attendanceDate = date || new Date().toISOString().slice(0, 10);

    const studentPayload = {
      id: String(id),
      name,
      cedula: cedula || null,
      email,
      phone: phone || null,
      year: Number(year),
    };

    const studentUpsert = await supabaseFetch('/students?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
      body: JSON.stringify([studentPayload]),
    });
    const studentData = await studentUpsert.json().catch(() => []);

    if (!studentUpsert.ok) {
      return res.status(studentUpsert.status).json({
        error: studentData.message || studentData.error || 'No se pudo guardar el estudiante en Supabase.',
      });
    }

    const currentStudentResponse = await supabaseFetch(`/students?id=eq.${encodeURIComponent(String(id))}&select=*`);
    const currentStudents = await currentStudentResponse.json().catch(() => []);
    const currentStudent = Array.isArray(currentStudents) && currentStudents.length ? currentStudents[0] : {};

    const attendanceMap = currentStudent.attendance || {};
    attendanceMap[subject] = { status, label: subjectLabel || subject };

    const attendanceByDateMap = currentStudent.attendance_by_date || {};
    const previousStatus = attendanceByDateMap[attendanceDate]?.[subject]?.status
      || currentStudent.attendance?.[subject]?.status
      || 'Sin registro';
    attendanceByDateMap[attendanceDate] = attendanceByDateMap[attendanceDate] || {};
    const markedAt = new Date().toISOString();
    attendanceByDateMap[attendanceDate][subject] = {
      status,
      time: markedAt,
      teacher: teacherName || '',
    };

    const patchStudent = await supabaseFetch(`/students?id=eq.${encodeURIComponent(String(id))}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        attendance: attendanceMap,
        attendance_by_date: attendanceByDateMap,
        name,
        cedula: cedula || currentStudent.cedula || null,
        email,
        phone: phone || currentStudent.phone || null,
        year: Number(year),
      }),
    });
    const patchedStudent = await patchStudent.json().catch(() => []);
    if (!patchStudent.ok) {
      return res.status(patchStudent.status).json({
        error: patchedStudent.message || patchedStudent.error || 'No se pudo actualizar la asistencia del estudiante.',
      });
    }

    const attendanceRow = {
      student_id: String(id),
      date: attendanceDate,
      subject,
      subject_label: subjectLabel || subject,
      status,
      marked_at: markedAt,
      marked_by: teacherName || null,
      email_sent_at: null,
    };

    const attendanceInsert = await supabaseFetch(`/attendances?on_conflict=student_id,date,subject`, {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
      body: JSON.stringify([attendanceRow]),
    });
    const attendanceResult = await attendanceInsert.json().catch(() => []);

    if (!attendanceInsert.ok) {
      return res.status(attendanceInsert.status).json({
        error: attendanceResult.message || attendanceResult.error || 'No se pudo registrar la asistencia.',
      });
    }

    const attendanceRecord = Array.isArray(attendanceResult) ? attendanceResult[0] : attendanceResult;
    await saveAuditLog({
      actorName: teacherName,
      action: 'Cambió estado de asistencia',
      entityType: 'attendance',
      entityId: String(id),
      studentName: name,
      details: {
        fecha: attendanceDate,
        materia: subjectLabel || subject,
        antes: previousStatus,
        despues: status,
      },
    });

    return res.status(200).json({
      success: true,
      student: Array.isArray(patchedStudent) ? patchedStudent[0] : patchedStudent,
      attendance: attendanceRecord,
      attendanceTime: attendanceRecord?.marked_at || markedAt,
      date: attendanceDate,
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Error guardando asistencia en Supabase.',
      details: error.message,
    });
  }
};
