// CONFIGURACIÓN DE ENLACES
const SHEET_CSV_URL = `https://docs.google.com/spreadsheets/d/e/2PACX-1vR2dzgdf5bWl2KBYcGTWxjjiIk6qKQ5NWjde1eyiv0Gy0velu_8JTPdu8O8WicEJQ/pub?output=csv`;
const API_SYNC_STATE = window.APP_CONFIG.api.syncState;
const API_STUDENTS = window.APP_CONFIG.api.students;
const API_ATTENDANCE = window.APP_CONFIG.api.attendance;
const API_MATERIALS = window.APP_CONFIG.api.academicMaterials;
const PORTAL_BASE_PATH = window.location.pathname.match(/^(.*\/portal-estudiantes\.html)(?:\/.*)?$/)?.[1] || window.location.pathname;
const ATTENDANCE_CALCULATIONS = window.ATTENDANCE_CALCULATIONS;
const SCHOOL_YEAR = {
  start: Number(ATTENDANCE_CALCULATIONS.lapses[0].start.slice(0, 4)),
  end: Number(ATTENDANCE_CALCULATIONS.lapses[ATTENDANCE_CALCULATIONS.lapses.length - 1].end.slice(0, 4)),
};
const PERIODOS_PAGO = [
  { id: 'inscripcion', label: 'Inscripción' },
  { id: 'enero', label: 'Enero' },
  { id: 'febrero', label: 'Febrero' },
  { id: 'marzo', label: 'Marzo' },
  { id: 'abril', label: 'Abril' },
  { id: 'mayo', label: 'Mayo' },
  { id: 'junio', label: 'Junio' },
  { id: 'julio', label: 'Julio' },
  { id: 'agosto', label: 'Agosto' },
  { id: 'septiembre', label: 'Septiembre' },
  { id: 'octubre', label: 'Octubre' },
  { id: 'noviembre', label: 'Noviembre' },
  { id: 'diciembre', label: 'Diciembre' },
];

let datosEstudianteActual = null;
let chartsInstancias = {};
let boletaAutorizadaActual = false;
let modoVistaAdministrativaBoleta = false;
let materialesEstudianteYear = null;
let modoEdicionPorcentajesAsistencia = false;
let edicionRegistroAsistenciaActual = null;
let elementoAntesDelModalAsistencia = null;
const CEDULA_ESTUDIANTE_PORCENTAJES_EDITABLES = '36704008';
const USUARIO_EDITOR_PORCENTAJES = '14965485';
const NOMBRE_EDITOR_PORCENTAJES = ['andy', 'suarez'];
const CLAVE_PORCENTAJES_ESTUDIANTE = '__student__';
const MATERIAS_EXCLUIDAS_DE_GRAFICAS = new Set([
  'orientacion-convivencia',
  'crp',
  'frances',
]);

const SHEET_SUBJECT_NAMES = {
  castellano: ['Castellano'],
  ingles: ['Ingles', 'Inglés'],
  matematica: ['Matematica', 'Matemática', 'Matemáticas'],
  matematicas: ['Matematica', 'Matemática', 'Matemáticas'],
  'educacion-fisica': ['Educacion Fisica', 'Educación Física'],
  'arte-patrimonio': ['Arte y Patrimonio'],
  'ciencias-naturales': ['Ciencias Naturales'],
  fisica: ['Fisica', 'Física'],
  quimica: ['Quimica', 'Química'],
  biologia: ['Biologia', 'Biología'],
  'ciencias-tierra': ['Ciencias de la Tierra'],
  ghc: ['Geografia, historia y ciudadania', 'GHC'],
  'formacion-soberania': ['Formacion para la Soberania', 'Formación para la Soberanía'],
  'orientacion-convivencia': ['Orientacion y Convivencia', 'Orientación y Convivencia'],
  frances: ['Frances', 'Francés'],
  crp: ['CRP'],
};

const normalizarTexto = (texto) => texto ? String(texto).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim() : "";
const normalizarCedula = (cedula) => String(cedula || '').trim().toUpperCase().replace(/\D/g, '') || String(cedula || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
const nombreCompletoMayusculas = (nombre) => String(nombre || '').trim().replace(/\s+/g, ' ').toUpperCase();
const normalizarMontoPago = (valor) => {
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : 0;
};

const parametrosAsistenciaEscolar = () => {
  const { lapses } = ATTENDANCE_CALCULATIONS;
  return `&attendanceStartDate=${lapses[0].start}&attendanceEndDate=${lapses[lapses.length - 1].end}`;
};

const coincideConEstudiante = (registro, estudiante) => {
  const cedulaKey = obtenerClaveEstudiante(estudiante, 'cedula');
  const nombreKey = obtenerClaveEstudiante(estudiante, 'nombre');
  const cedulaRegistroKey = obtenerClaveEstudiante(registro, 'cedula');
  const nombreRegistroKey = obtenerClaveEstudiante(registro, 'nombre');
  const cedulaEstudiante = normalizarCedula(estudiante[cedulaKey]);
  const nombreEstudiante = normalizarTexto(estudiante[nombreKey] || estudiante.Nombre || estudiante.name);
  const cedulaRegistro = normalizarCedula(registro[cedulaRegistroKey] || registro.identificacion);
  const nombreRegistro = normalizarTexto(registro[nombreRegistroKey] || registro.name || registro.Nombre);

  if (cedulaEstudiante && cedulaRegistro) {
    return cedulaEstudiante === cedulaRegistro;
  }
  return Boolean(nombreEstudiante && nombreRegistro && nombreEstudiante === nombreRegistro);
};

const obtenerClaveEstudiante = (estudiante, tipo) => Object.keys(estudiante || {}).find(key => {
  const clave = normalizarTexto(key);
  if (tipo === 'cedula') return clave.includes('cedula');
  if (tipo === 'ano') return clave.includes('ano') || clave.includes('grado');
  return clave.includes('nombre') || clave.includes('estudiante') || clave === 'name';
});

const parseCsvLine = (line) => {
  const values = [];
  let value = '';
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    const nextCharacter = line[index + 1];
    if (character === '"' && quoted && nextCharacter === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === ',' && !quoted) {
      values.push(value.trim());
      value = '';
    } else {
      value += character;
    }
  }
  values.push(value.trim());
  return values;
};

const obtenerNotasDeSheets = async () => {
  try {
    const response = await fetch(`${SHEET_CSV_URL}&t=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Google Sheets respondió con ${response.status}`);

    const text = await response.text();
    const rows = text.split(/\r?\n/).filter(row => row.trim() !== '').map(parseCsvLine);
    if (!rows.length) return [];

    const headers = rows[0].map(header => header.replace(/^\uFEFF/, '').trim());
    return rows.slice(1).map(row => headers.reduce((student, header, index) => {
      student[header] = row[index] || '';
      return student;
    }, {}));
  } catch (error) {
    console.error('Error al leer Google Sheets:', error);
    return null;
  }
};
const tieneNotasDelModulo = (estudiante) => (
  estudiante?.grades && Object.keys(estudiante.grades).length > 0
);

const normalizarNota = (valor) => {
  if (valor === null || valor === undefined || valor === '') return null;
  const nota = Number(String(valor).replace(',', '.'));
  return Number.isFinite(nota) ? nota : null;
};

const obtenerNotaLegada = (estudiante, subjectId, lapso) => {
  const nombres = SHEET_SUBJECT_NAMES[subjectId] || [];
  const columnas = nombres.map((materia) => normalizarTexto(`${materia}_${lapso}`).replace(/\s+/g, ''));
  const columna = Object.keys(estudiante || {}).find((nombre) => (
    columnas.includes(normalizarTexto(nombre).replace(/\s+/g, ''))
  ));
  return columna ? estudiante[columna] || '-' : '-';
};

const extraerValorColumna = (estudiante, subjectId, lapso) => {
  const grades = estudiante?.grades?.[subjectId];
  if (lapso === 'Final') {
    const definitiva = window.calculateDefinitiveGrade(grades);
    if (definitiva) return definitiva.roundedGrade;
    const savedFinal = normalizarNota(grades?.Final);
    if (savedFinal !== null) return savedFinal;
    if (!tieneNotasDelModulo(estudiante)) {
      const legacyFinal = normalizarNota(obtenerNotaLegada(estudiante, subjectId, 'Final'));
      if (legacyFinal !== null) return legacyFinal;
      const legacyGrades = Object.fromEntries(['1er', '2do', '3er'].map((period) => (
        [period, normalizarNota(obtenerNotaLegada(estudiante, subjectId, period))]
      )));
      return window.calculateDefinitiveGrade(legacyGrades)?.roundedGrade ?? '-';
    }
    return '-';
  } else if (grades && Object.prototype.hasOwnProperty.call(grades, lapso)) {
    return normalizarNota(grades[lapso]);
  }

  return tieneNotasDelModulo(estudiante) ? '-' : obtenerNotaLegada(estudiante, subjectId, lapso);
};

const formatearNota = (valor) => {
  const nota = normalizarNota(valor);
  if (nota === null) return '-';
  const texto = Number.isInteger(nota) ? String(nota) : String(Number(nota.toFixed(2)));
  return nota < 10 ? texto.padStart(2, '0') : texto;
};

const aplicarEstiloNotaBaja = (cell, valor) => {
  const nota = normalizarNota(valor);
  if (nota !== null && nota < 10) {
    cell.classList.add('nota-baja');
  } else {
    cell.classList.remove('nota-baja');
  }
};

const actualizarTexto = (id, valor) => {
  const elemento = document.getElementById(id);
  if (elemento) {
    elemento.textContent = valor || '-';
    aplicarEstiloNotaBaja(elemento, valor);
  }
};

const obtenerPromedio = (estudiante, materias, periodo) => {
  const notas = materias
    .map(({ id }) => normalizarNota(extraerValorColumna(estudiante, id, periodo)))
    .filter((nota) => nota !== null);
  if (!notas.length) return '-';
  const promedio = notas.reduce((total, nota) => total + nota, 0) / notas.length;
  return promedio.toFixed(2);
};

const calcularInasistencias = (estudiante) => {
  const totals = {};
  const bySubject = {};
  ATTENDANCE_CALCULATIONS.lapses.forEach(({ id, start, end }) => {
    const lapso = ATTENDANCE_CALCULATIONS.calculate(estudiante, { startDate: start, endDate: end });
    totals[id] = { absences: lapso.absences, classes: lapso.total };
    Object.entries(lapso.bySubject).forEach(([subjectId, counts]) => {
      bySubject[subjectId] = bySubject[subjectId] || {};
      bySubject[subjectId][id] = { absences: counts.absences, classes: counts.total };
    });
  });
  return { totals, bySubject };
};

const formatearPorcentajeInasistencia = ({ absences, classes }) => (
  classes ? `${Math.round((absences / classes) * 100)}%` : '-'
);

const formatearPromedioPorcentajeInasistencia = (estudiante, inasistencias, materias, periodo) => {
  if (!materias.length) return '-';

  let tienePorcentajes = false;
  const sumaPorcentajes = materias.reduce((total, subjectId) => {
    const override = obtenerPorcentajeAsistenciaOverride(estudiante, subjectId, periodo);
    if (override !== null) {
      tienePorcentajes = true;
      return total + Number(override.toFixed(1));
    }

    const registros = inasistencias.bySubject[subjectId] || {};
    const conteo = periodo === 'total'
      ? Object.values(registros).reduce((sum, lapso) => ({
        absences: sum.absences + lapso.absences,
        classes: sum.classes + lapso.classes,
      }), { absences: 0, classes: 0 })
      : registros[periodo] || { absences: 0, classes: 0 };

    if (!conteo.classes) return total;
    tienePorcentajes = true;
    return total + Number(((conteo.absences / conteo.classes) * 100).toFixed(1));
  }, 0);

  if (!tienePorcentajes) return '-';
  return `${Math.round(sumaPorcentajes / materias.length)}%`;
};

const obtenerPorcentajesAsistenciaOverride = (estudiante) => (
  estudiante?.attendance_percentage_overrides
  || estudiante?.attendancePercentageOverrides
  || {}
);

const obtenerPorcentajeAsistenciaOverride = (estudiante, subjectId, period) => {
  const value = obtenerPorcentajesAsistenciaOverride(estudiante)?.[subjectId]?.[period];
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
};

const formatearPorcentajeManual = (value) => `${Math.round(value)}%`;

const obtenerRegistrosAsistenciaPorPeriodo = (estudiante, subjectId, period) => {
  const lapso = ATTENDANCE_CALCULATIONS.lapses.find((entry) => entry.id === period);
  if (!lapso) return [];
  return Object.entries(ATTENDANCE_CALCULATIONS.normalizeRecords(estudiante))
    .filter(([date]) => date >= lapso.start && date <= lapso.end)
    .map(([date, subjects]) => {
      const savedStatus = subjects?.[subjectId];
      const status = typeof savedStatus === 'object' && savedStatus !== null
        ? savedStatus.status
        : savedStatus;
      return { date, status };
    })
    .filter(({ status }) => status === 'asistente' || status === 'inasistente')
    .sort((first, second) => first.date.localeCompare(second.date));
};

const obtenerUsuarioAutorizadoParaEditarPorcentajes = () => {
  try {
    const user = JSON.parse(sessionStorage.getItem('activeUser') || 'null');
    const session = window.getSupabaseAuthSession?.();
    const isSpecialEditor = normalizarCedula(user?.username) === USUARIO_EDITOR_PORCENTAJES;
    const identity = normalizarTexto(`${user?.name || ''} ${user?.username || ''}`).split(/\s+/);
    const isAndySuarez = NOMBRE_EDITOR_PORCENTAJES.every((part) => identity.includes(part));
    return session?.access_token
      && (user?.esAdmin || user?.puedeGestionarBoletas || isSpecialEditor || isAndySuarez)
      ? user
      : null;
  } catch (error) {
    console.error('No se pudo consultar la sesión para editar porcentajes:', error);
    return null;
  }
};

const obtenerUsuarioAutorizadoParaVistaAdministrativaBoleta = () => {
  try {
    const user = JSON.parse(sessionStorage.getItem('activeUser') || 'null');
    const session = window.getSupabaseAuthSession?.();
    const identity = normalizarTexto(`${user?.name || ''} ${user?.username || ''}`);
    const isSystemsUser = String(user?.username || '').trim().toLowerCase() === 'sistemas123';
    return session?.access_token
      && (user?.puedeGestionarBoletas === true || identity.includes('nestor') || identity.includes('andy') || isSystemsUser)
      ? user
      : null;
  } catch (error) {
    console.error('No se pudo consultar la sesión para ver la boleta administrativa:', error);
    return null;
  }
};

const puedeEditarPorcentajesAsistencia = (estudiante) => {
  if (modoVistaAdministrativaBoleta) return false;
  const cedulaKey = obtenerClaveEstudiante(estudiante, 'cedula');
  return normalizarCedula(estudiante?.[cedulaKey] || estudiante?.cedula)
    === CEDULA_ESTUDIANTE_PORCENTAJES_EDITABLES
    && Boolean(obtenerUsuarioAutorizadoParaEditarPorcentajes());
};

const esEstudianteConAsistenciaEditable = (estudiante) => {
  const cedulaKey = obtenerClaveEstudiante(estudiante, 'cedula');
  return normalizarCedula(estudiante?.[cedulaKey] || estudiante?.cedula)
    === CEDULA_ESTUDIANTE_PORCENTAJES_EDITABLES;
};

const obtenerMensajeAccesoEdicionAsistencia = () => {
  if (window.getSupabaseAuthSession?.()?.access_token) {
    return 'La cuenta conectada no tiene permiso para gestionar boletas. Solicita al administrador que habilite ese permiso.';
  }
  return 'Abre este portal en la misma pestaña donde iniciaste sesión con una cuenta autorizada para gestionar boletas.';
};

const agregarCeldaPorcentajeAsistencia = (row, estudiante, subjectId, period, calculado) => {
  const cell = row.tagName === 'TD' ? row : row.insertCell();
  if (subjectId === CLAVE_PORCENTAJES_ESTUDIANTE) {
    cell.textContent = calculado;
    return;
  }

  const override = obtenerPorcentajeAsistenciaOverride(estudiante, subjectId, period);
  if (modoEdicionPorcentajesAsistencia && puedeEditarPorcentajesAsistencia(estudiante)) {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.max = '100';
    input.step = '0.1';
    input.className = 'attendance-percentage-input';
    input.dataset.attendancePercentage = 'true';
    input.dataset.subjectId = subjectId;
    input.dataset.period = period;
    input.value = override === null ? '' : String(override);
    input.placeholder = calculado === '-' ? '-' : calculado.replace('%', '');
    input.setAttribute('aria-label', `Porcentaje de inasistencia ${subjectId} ${period}`);
    cell.replaceChildren(input);
    return;
  }
  const porcentaje = override === null ? calculado : formatearPorcentajeManual(override);
  if (period !== 'total' && !modoVistaAdministrativaBoleta && esEstudianteConAsistenciaEditable(estudiante)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'attendance-record-edit';
    button.dataset.attendanceSubject = subjectId;
    button.dataset.attendancePeriod = period;
    button.setAttribute('aria-label', `Editar las asistencias de ${subjectId}, ${period} lapso. Porcentaje actual: ${porcentaje}`);
    const value = document.createElement('span');
    value.textContent = porcentaje;
    const mark = document.createElement('span');
    mark.className = 'attendance-record-edit-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = '✎';
    button.append(value, mark);
    cell.replaceChildren(button);
    return;
  }
  cell.textContent = porcentaje;
};

const crearFilaMateria = (
  estudiante,
  subjectId,
  inasistenciasPorMateria,
  pendingSubjectsById,
  includeReviewCells = true,
) => {
  const display = window.REPORT_SUBJECT_DISPLAY[subjectId] || { label: subjectId.toUpperCase() };
  const row = document.createElement('tr');
  const subjectCell = row.insertCell();
  subjectCell.className = 'col-area';
  if (subjectId === 'ingles') subjectCell.classList.add('col-area-wide-label');
  subjectCell.textContent = display.label;

  ['1er', '2do', '3er', 'Final'].forEach((period) => {
    const value = extraerValorColumna(estudiante, subjectId, period);
    const cell = row.insertCell();
    cell.textContent = subjectId === 'crp' && period === 'Final'
      ? window.convertCRPGrade(value)
      : formatearNota(value);
    aplicarEstiloNotaBaja(cell, value);
  });
  const inasistencias = inasistenciasPorMateria[subjectId];
  ['1er', '2do', '3er'].forEach((period) => {
    agregarCeldaPorcentajeAsistencia(
      row,
      estudiante,
      subjectId,
      period,
      formatearPorcentajeInasistencia(inasistencias?.[period] || { absences: 0, classes: 0 }),
    );
  });
  const totalInasistencias = ['1er', '2do', '3er'].reduce((total, period) => ({
    absences: total.absences + (inasistencias?.[period]?.absences || 0),
    classes: total.classes + (inasistencias?.[period]?.classes || 0),
  }), { absences: 0, classes: 0 });
  agregarCeldaPorcentajeAsistencia(
    row,
    estudiante,
    subjectId,
    'total',
    formatearPorcentajeInasistencia(totalInasistencias),
  );
  const pendingSubject = pendingSubjectsById.get(subjectId);
  if (includeReviewCells) {
    for (let index = 0; index < 3; index += 1) {
      const grade = normalizarNota(pendingSubject?.revisions?.[index]);
      const cell = row.insertCell();
      cell.textContent = grade === null ? '-' : formatearNota(grade);
      aplicarEstiloNotaBaja(cell, grade);
    }
  }
  return row;
};

const renderizarBoletaEstudiante = (estudiante) => {
  const year = Number(estudiante?.year);
  const materias = window.REPORT_SUBJECT_IDS_BY_YEAR[year] || [];
  const participacion = window.REPORT_PARTICIPATION_IDS_BY_YEAR[year] || [];
  const materiasPromedioInasistencia = [...new Set([...materias, ...participacion])];
  const cuerpo = document.getElementById('tablaNotasBody');
  const pieTabla = document.getElementById('tablaNotasFooter');
  const filaPromedio = pieTabla?.querySelector('.row-promedio');
  const materiasPlan = materias.map((id) => ({ id }));
  const inasistencias = calcularInasistencias(estudiante);
  const pendingSubjects = Array.isArray(estudiante?.pendingSubjects) ? estudiante.pendingSubjects : [];
  const matterPendingSubjects = Array.isArray(estudiante?.matterPendingSubjects)
    ? estudiante.matterPendingSubjects
    : [];
  const pendingSubjectsById = new Map(pendingSubjects.map((pendingSubject) => [pendingSubject.subjectId, pendingSubject]));

  if (cuerpo) {
    cuerpo.replaceChildren(...materias.map((subjectId) => (
      crearFilaMateria(estudiante, subjectId, inasistencias.bySubject, pendingSubjectsById)
    )));
  }
  if (pieTabla && filaPromedio) {
    const filasParticipacion = [];
    if (participacion.length) {
      const headerRow = document.createElement('tr');
      headerRow.className = 'row-seccion-header';
      const headerCell = headerRow.insertCell();
      headerCell.colSpan = 9;
      headerCell.textContent = 'PARTICIPACIÓN EN GRUPO DE CREACIÓN, RECREACIÓN Y PRODUCCIÓN';
      filasParticipacion.push(
        headerRow,
        ...participacion.map((subjectId) => (
          crearFilaMateria(estudiante, subjectId, inasistencias.bySubject, pendingSubjectsById, false)
        )),
      );
    }
    pieTabla.replaceChildren(filaPromedio, ...filasParticipacion);
  }

  actualizarTexto('prom1er', obtenerPromedio(estudiante, materiasPlan, '1er'));
  actualizarTexto('prom2do', obtenerPromedio(estudiante, materiasPlan, '2do'));
  actualizarTexto('prom3er', obtenerPromedio(estudiante, materiasPlan, '3er'));
  actualizarTexto('promFinal', obtenerPromedio(estudiante, materiasPlan, 'Final'));

  ['1er', '2do', '3er'].forEach((period) => {
    const cell = document.getElementById(`inas${period}`);
    if (cell) {
      agregarCeldaPorcentajeAsistencia(
        cell,
        estudiante,
        CLAVE_PORCENTAJES_ESTUDIANTE,
        period,
        formatearPromedioPorcentajeInasistencia(estudiante, inasistencias, materiasPromedioInasistencia, period),
      );
    }
  });
  const totalCell = document.getElementById('inasTotal');
  if (totalCell) {
    agregarCeldaPorcentajeAsistencia(
      totalCell,
      estudiante,
      CLAVE_PORCENTAJES_ESTUDIANTE,
      'total',
      formatearPromedioPorcentajeInasistencia(estudiante, inasistencias, materiasPromedioInasistencia, 'total'),
    );
  }

  const canEdit = puedeEditarPorcentajesAsistencia(estudiante);
  const controls = document.getElementById('attendancePercentageControls');
  const accessMessage = document.getElementById('attendancePercentageAccessMessage');
  const editButton = document.getElementById('editAttendancePercentages');
  const saveButton = document.getElementById('saveAttendancePercentages');
  const cancelButton = document.getElementById('cancelAttendancePercentageEdit');
  if (controls) controls.style.display = canEdit ? 'flex' : 'none';
  if (accessMessage) {
    accessMessage.style.display = !modoVistaAdministrativaBoleta
      && esEstudianteConAsistenciaEditable(estudiante)
      && !canEdit
      ? 'block'
      : 'none';
    if (accessMessage.style.display !== 'none') {
      accessMessage.textContent = obtenerMensajeAccesoEdicionAsistencia();
    }
  }
  if (editButton) editButton.style.display = modoEdicionPorcentajesAsistencia ? 'none' : '';
  if (saveButton) saveButton.style.display = modoEdicionPorcentajesAsistencia ? '' : 'none';
  if (cancelButton) cancelButton.style.display = modoEdicionPorcentajesAsistencia ? '' : 'none';

  const pendientesBody = document.getElementById('tablaPendientesBody');
  if (pendientesBody) {
    pendientesBody.replaceChildren();
    if (!matterPendingSubjects.length) {
      for (let rowIndex = 0; rowIndex < 2; rowIndex += 1) {
        const row = pendientesBody.insertRow();
        for (let cellIndex = 0; cellIndex < 5; cellIndex += 1) {
          row.insertCell().textContent = '\u00a0';
        }
      }
    } else {
      matterPendingSubjects.forEach((pendingSubject) => {
        const row = pendientesBody.insertRow();
        row.insertCell().textContent = pendingSubject.subjectLabel || pendingSubject.subjectId || '-';
        for (let index = 0; index < 4; index += 1) {
          const grade = normalizarNota(pendingSubject.revisions?.[index]);
          const cell = row.insertCell();
          cell.textContent = grade === null ? '-' : formatearNota(grade);
          aplicarEstiloNotaBaja(cell, grade);
        }
      });
    }
  }

  const seccionKey = Object.keys(estudiante || {}).find((key) => normalizarTexto(key).includes('seccion'));
  actualizarTexto('anoEscolarDisplay', `AÑO ESCOLAR ${SCHOOL_YEAR.start}-${SCHOOL_YEAR.end}`);
  actualizarTexto('anoDisplay', Number.isFinite(year) ? `${year}º` : '-');
  actualizarTexto('seccionDisplay', estudiante?.[seccionKey] || 'U');

  const materiasGrafico = [...new Set([...materias, ...participacion])]
    .map((id) => [id, window.REPORT_SUBJECT_DISPLAY[id]?.code || id]);
  document.querySelector('.graficos-container')
    ?.classList.toggle('graficos-container--many-subjects', materiasGrafico.length >= 12);
  renderizarGraficos(materiasGrafico, estudiante, estudiante, estudiante);
};

const mostrarEstadoPorcentajesAsistencia = (message, isError = false) => {
  const status = document.getElementById('attendancePercentageStatus');
  if (!status) return;
  status.textContent = message;
  status.style.display = message ? 'block' : 'none';
  status.style.color = isError ? '#ff7d7d' : '#ffffff';
};

const cerrarEditorRegistrosAsistencia = () => {
  const modal = document.getElementById('attendanceRecordModal');
  if (modal) modal.hidden = true;
  edicionRegistroAsistenciaActual = null;
  if (elementoAntesDelModalAsistencia?.isConnected) elementoAntesDelModalAsistencia.focus();
  elementoAntesDelModalAsistencia = null;
};

const abrirEditorRegistrosAsistencia = (button) => {
  if (!puedeEditarPorcentajesAsistencia(datosEstudianteActual)) {
    mostrarEstadoPorcentajesAsistencia(obtenerMensajeAccesoEdicionAsistencia(), true);
    return;
  }
  const { attendanceSubject: subjectId, attendancePeriod: period } = button.dataset;
  const records = obtenerRegistrosAsistenciaPorPeriodo(datosEstudianteActual, subjectId, period);
  const subjectLabel = window.REPORT_SUBJECT_DISPLAY[subjectId]?.label || subjectId;
  if (!records.length) {
    mostrarEstadoPorcentajesAsistencia(
      `No hay asistencias originales por fecha de ${subjectLabel} en el ${period} lapso para editar.`,
      true,
    );
    return;
  }
  const title = document.getElementById('attendanceRecordTitle');
  const list = document.getElementById('attendanceRecordList');
  const modal = document.getElementById('attendanceRecordModal');
  const status = document.getElementById('attendanceRecordStatus');
  if (!title || !list || !modal || !status) return;
  title.textContent = `${subjectLabel} · ${period} lapso`;
  status.textContent = '';
  list.replaceChildren();
  records.forEach(({ date, status: currentStatus }) => {
    const label = document.createElement('label');
    label.className = 'attendance-record-item';
    const dateText = document.createElement('span');
    dateText.textContent = date;
    const select = document.createElement('select');
    select.dataset.attendanceRecord = 'true';
    select.dataset.date = date;
    select.dataset.subjectId = subjectId;
    [['asistente', 'Asistente'], ['inasistente', 'Inasistente']].forEach(([value, text]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      option.selected = value === currentStatus;
      select.append(option);
    });
    label.append(dateText, select);
    list.append(label);
  });
  edicionRegistroAsistenciaActual = { subjectId, period, records };
  elementoAntesDelModalAsistencia = button;
  modal.hidden = false;
  document.getElementById('cancelAttendanceRecordEdit')?.focus();
};

document.getElementById('boletaPanel').addEventListener('click', (event) => {
  const button = event.target.closest('.attendance-record-edit');
  if (button) abrirEditorRegistrosAsistencia(button);
});

document.getElementById('cancelAttendanceRecordEdit').addEventListener('click', cerrarEditorRegistrosAsistencia);

document.getElementById('saveAttendanceRecordEdit').addEventListener('click', async (event) => {
  if (!edicionRegistroAsistenciaActual || !puedeEditarPorcentajesAsistencia(datosEstudianteActual)) return;
  const button = event.currentTarget;
  const inputs = [...document.querySelectorAll('[data-attendance-record="true"]')];
  const records = inputs
    .map((input) => ({
      date: input.dataset.date,
      subject: input.dataset.subjectId,
      period: edicionRegistroAsistenciaActual.period,
      status: input.value,
    }))
    .filter((record) => edicionRegistroAsistenciaActual.records.some((original) => (
      original.date === record.date && original.status !== record.status
    )));
  if (!records.length) {
    cerrarEditorRegistrosAsistencia();
    return;
  }

  button.disabled = true;
  const status = document.getElementById('attendanceRecordStatus');
  let result = {};
  const applyUpdatedRecords = (updatedRecords) => {
    const attendanceByDate = { ...(datosEstudianteActual.attendance_by_date || {}) };
    updatedRecords.forEach((record) => {
      attendanceByDate[record.date] = { ...(attendanceByDate[record.date] || {}) };
      attendanceByDate[record.date][record.subject] = record.status;
    });
    datosEstudianteActual.attendance_by_date = attendanceByDate;
    if (result.student?.attendance_percentage_overrides) {
      datosEstudianteActual.attendance_percentage_overrides = result.student.attendance_percentage_overrides;
    }
  };
  try {
    const user = obtenerUsuarioAutorizadoParaEditarPorcentajes();
    const response = await window.apiFetch(API_ATTENDANCE, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: datosEstudianteActual.id,
        records,
        actorName: user?.name || '',
      }),
    });
    result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || `Error ${response.status}`);
      error.updatedRecords = result.updatedRecords || [];
      throw error;
    }
    applyUpdatedRecords(result.records || records);
    cerrarEditorRegistrosAsistencia();
    renderizarBoletaEstudiante(datosEstudianteActual);
    mostrarEstadoPorcentajesAsistencia('Las asistencias originales se actualizaron y los porcentajes fueron recalculados.');
  } catch (error) {
    console.error('No se pudieron actualizar las asistencias originales:', error);
    if (error.updatedRecords?.length) {
      applyUpdatedRecords(error.updatedRecords);
      renderizarBoletaEstudiante(datosEstudianteActual);
    }
    if (status) status.textContent = error.message || 'No se pudieron guardar los cambios.';
  } finally {
    button.disabled = false;
  }
});

document.getElementById('editAttendancePercentages').addEventListener('click', () => {
  if (!puedeEditarPorcentajesAsistencia(datosEstudianteActual)) return;
  modoEdicionPorcentajesAsistencia = true;
  mostrarEstadoPorcentajesAsistencia('Deja vacío un campo para usar el porcentaje calculado.');
  renderizarBoletaEstudiante(datosEstudianteActual);
});

document.getElementById('cancelAttendancePercentageEdit').addEventListener('click', () => {
  modoEdicionPorcentajesAsistencia = false;
  mostrarEstadoPorcentajesAsistencia('');
  renderizarBoletaEstudiante(datosEstudianteActual);
});

document.getElementById('saveAttendancePercentages').addEventListener('click', async (event) => {
  if (!puedeEditarPorcentajesAsistencia(datosEstudianteActual)) return;
  const button = event.currentTarget;
  const overrides = {};
  const inputs = [...document.querySelectorAll('[data-attendance-percentage="true"]')];
  for (const input of inputs) {
    const value = input.value.trim();
    if (!value) continue;
    const percentage = Number(value);
    if (!input.validity.valid || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
      input.focus();
      mostrarEstadoPorcentajesAsistencia('Cada porcentaje debe ser un número entre 0 y 100.', true);
      return;
    }
    const { subjectId, period } = input.dataset;
    overrides[subjectId] = overrides[subjectId] || {};
    overrides[subjectId][period] = percentage;
  }

  button.disabled = true;
  try {
    const user = obtenerUsuarioAutorizadoParaEditarPorcentajes();
    const response = await window.apiFetch(API_STUDENTS, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: datosEstudianteActual.id,
        attendancePercentageOverrides: overrides,
        actorName: user?.name || '',
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Error ${response.status}`);
    datosEstudianteActual.attendance_percentage_overrides = result.attendance_percentage_overrides || overrides;
    modoEdicionPorcentajesAsistencia = false;
    renderizarBoletaEstudiante(datosEstudianteActual);
    mostrarEstadoPorcentajesAsistencia('Los porcentajes de asistencia se guardaron correctamente.');
  } catch (error) {
    console.error('No se pudieron guardar los porcentajes de asistencia:', error);
    mostrarEstadoPorcentajesAsistencia(error.message || 'No se pudieron guardar los porcentajes.', true);
  } finally {
    button.disabled = false;
  }
});

const renderizarGraficos = (materias, datosPrimerLapso, datosSegundoLapso, datosTercerLapso) => {
  if (typeof Chart === 'undefined') return;

  const colores = ['#4472c4', '#c00000', '#70ad47'];
  const transformarNotaParaGrafica = (nota) => (nota > 18 ? 18 + ((nota - 18) * 3) : nota);
  const recuperarNotaDeGrafica = (valor) => (valor > 18 ? 18 + ((valor - 18) / 3) : valor);
  const lapsos = [
    ['chart1erLapso', '1er', datosPrimerLapso, colores[0]],
    ['chart2doLapso', '2do', datosSegundoLapso, colores[1]],
    ['chart3erLapso', '3er', datosTercerLapso, colores[2]],
  ];
  const materiasParaGraficar = materias.filter(([materia]) => (
    !MATERIAS_EXCLUIDAS_DE_GRAFICAS.has(materia)
  ));
  const etiquetas = materiasParaGraficar.map(([, codigo]) => codigo);

  lapsos.forEach(([id, lapso, datos, color]) => {
    const canvas = document.getElementById(id);
    if (!canvas) return;
    chartsInstancias[id]?.destroy();

    chartsInstancias[id] = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: etiquetas,
        datasets: [{
          data: materiasParaGraficar.map(([materia]) => {
            const valor = Number.parseFloat(String(extraerValorColumna(datos, materia, lapso)).replace(',', '.'));
            return Number.isFinite(valor) ? transformarNotaParaGrafica(valor) : null;
          }),
          backgroundColor: color,
          borderColor: color,
          borderWidth: 0,
          barPercentage: 0.42,
          categoryPercentage: 0.8,
        }],
      },
      options: {
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => {
                const nota = recuperarNotaDeGrafica(context.parsed.y);
                return String(Number(nota.toFixed(2)));
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              autoSkip: false,
              minRotation: 0,
              maxRotation: 0,
              color: '#333333',
              font: { size: 8 },
            },
          },
          y: {
            beginAtZero: true,
            min: 0,
            max: 24,
            afterBuildTicks: (axis) => {
              axis.ticks = [0, 6, 12, 18, 24].map((value) => ({ value }));
            },
            ticks: {
              autoSkip: false,
              precision: 0,
              color: '#333333',
              font: { size: 10 },
              callback: (value) => String(value === 24 ? 20 : value),
            },
            grid: { color: '#b7b7b7', lineWidth: 1 },
          },
        },
      },
    });
  });
};

window.descargarBoletaPDF = async () => {
  if (!datosEstudianteActual) return;
  if (modoEdicionPorcentajesAsistencia) {
    window.alert('Guarda o cancela la edición de los porcentajes antes de descargar la boleta.');
    return;
  }

  const boton = document.getElementById('btnDescargarBoleta');
  const textoOriginal = boton?.textContent;
  if (boton) {
    boton.disabled = true;
    boton.textContent = 'Generando PDF...';
  }

  try {
    await window.loadPdfLibraries();
    const { jsPDF } = window.jspdf;
    const documento = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
    const boleta = document.querySelector('.boletin-paper');
    const imagenBoleta = await window.html2canvas(boleta, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#ffffff',
    });
    const margen = 8;
    const anchoPagina = documento.internal.pageSize.getWidth();
    const altoPagina = documento.internal.pageSize.getHeight();
    const anchoDisponible = anchoPagina - (margen * 2);
    const altoDisponible = altoPagina - (margen * 2);
    const altoProporcional = (imagenBoleta.height * anchoDisponible) / imagenBoleta.width;
    const escala = Math.min(1, altoDisponible / altoProporcional);
    const anchoFinal = anchoDisponible * escala;
    const altoFinal = altoProporcional * escala;
    const posicionX = (anchoPagina - anchoFinal) / 2;
    const posicionY = (altoPagina - altoFinal) / 2;

    documento.addImage(imagenBoleta.toDataURL('image/png'), 'PNG', posicionX, posicionY, anchoFinal, altoFinal);
    const nombre = nombreCompletoMayusculas(datosEstudianteActual.Nombre || 'estudiante').replace(/\s+/g, '_');
    documento.save(`Boleta_${nombre}.pdf`);
  } catch (error) {
    console.error('Error generando boleta PDF:', error);
    window.alert('No se pudo generar la boleta PDF. Verifica tu conexión e inténtalo de nuevo.');
  } finally {
    if (boton) {
      boton.disabled = false;
      boton.textContent = textoOriginal;
    }
  }
};

window.descargarReciboPDF = async () => {
  const receipt = document.querySelector('.recibo-paper');
  const button = document.getElementById('btnDescargarReciboPDF');
  if (!receipt || !datosEstudianteActual) {
    window.alert('No se pudo preparar el recibo. Vuelve a cargar los datos del estudiante.');
    return;
  }

  const originalText = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = 'Generando PDF...';
  }

  try {
    await window.loadPdfLibraries();
    const { jsPDF } = window.jspdf;
    const documento = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
    const imagenRecibo = await window.html2canvas(receipt, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#ffffff',
    });
    const margen = 12;
    const anchoPagina = documento.internal.pageSize.getWidth();
    const altoPagina = documento.internal.pageSize.getHeight();
    const anchoDisponible = anchoPagina - (margen * 2);
    const altoDisponible = altoPagina - (margen * 2);
    const escala = anchoDisponible / imagenRecibo.width;
    const altoSegmento = Math.floor(altoDisponible / escala);
    for (let offsetY = 0; offsetY < imagenRecibo.height; offsetY += altoSegmento) {
      if (offsetY > 0) documento.addPage();
      const altoActual = Math.min(altoSegmento, imagenRecibo.height - offsetY);
      const segmento = document.createElement('canvas');
      segmento.width = imagenRecibo.width;
      segmento.height = altoActual;
      const contexto = segmento.getContext('2d');
      if (!contexto) throw new Error('No se pudo preparar una página del recibo PDF.');
      contexto.drawImage(
        imagenRecibo,
        0,
        offsetY,
        imagenRecibo.width,
        altoActual,
        0,
        0,
        imagenRecibo.width,
        altoActual,
      );
      documento.addImage(
        segmento.toDataURL('image/png'),
        'PNG',
        margen,
        margen,
        anchoDisponible,
        altoActual * escala,
      );
    }
    const nombre = String(datosEstudianteActual.Nombre || 'estudiante')
      .trim()
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .replace(/\s+/g, '_') || 'Estudiante';
    documento.save(`Recibo_${nombre}.pdf`);
  } catch (error) {
    console.error('Error generando el recibo PDF:', error);
    window.alert('No se pudo generar el recibo PDF. Verifica tu conexión e inténtalo de nuevo.');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
};

// Modificación importante: Fetch a la API en lugar de LocalStorage
const obtenerEstadoGlobalBackend = async () => {
  try {
    const response = await window.apiFetch(`${API_SYNC_STATE}?t=${Date.now()}`, { cache: 'no-store' });
    if (response.ok) return await response.json();
  } catch (error) {
    console.error("Error al consultar la autorización desde el backend:", error);
  }
  return null;
};

const valorBoletaAutorizada = (estudiante) => {
  if (!estudiante) return null;
  const estado = estudiante.BoletaVisible
    ?? estudiante.boleta_visible
    ?? estudiante.boletaVisible
    ?? estudiante.boletaAutorizada;
  if (estado === undefined || estado === null || estado === '') return null;
  if (typeof estado === 'boolean') return estado;
  const valorNormalizado = String(estado).toUpperCase().trim();
  if (['SI', 'SÍ', 'TRUE', '1', 'AUTORIZADO', 'AUTORIZADA'].includes(valorNormalizado)) return true;
  if (['NO', 'FALSE', '0', 'DESAUTORIZADO', 'DESAUTORIZADA'].includes(valorNormalizado)) return false;
  return null;
};

const verificarAutorizacionBoleta = async (estudiante) => {
  const estudianteRegistrado = await obtenerEstudiantePagosBackend(estudiante);
  const autorizacionDirecta = valorBoletaAutorizada(estudianteRegistrado);
  if (autorizacionDirecta !== null) return autorizacionDirecta;

  const backendData = await obtenerEstadoGlobalBackend();
  
  if (backendData && backendData.years) {
    let estadoEstudianteBackend = null;
    for (let year in backendData.years) {
      const estudiantesAno = backendData.years[year].students || [];
      const estudianteEncontrado = estudiantesAno.find(st => coincideConEstudiante(st, estudiante));
      
      if (estudianteEncontrado) {
        estadoEstudianteBackend = valorBoletaAutorizada(estudianteEncontrado);
        break;
      }
    }

    if (estadoEstudianteBackend !== null) return estadoEstudianteBackend;
  }

  return false;
};

const obtenerEstudiantePagosBackend = async (estudiante) => {
  const cedulaKey = obtenerClaveEstudiante(estudiante, 'cedula');
  const cedula = estudiante?.[cedulaKey];
  if (!cedula) return null;

  try {
    const response = await window.apiFetch(`${API_STUDENTS}?cedula=${encodeURIComponent(cedula)}&t=${Date.now()}${parametrosAsistenciaEscolar()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return null;
    const estudiantes = await response.json().catch(() => []);
    return Array.isArray(estudiantes)
      ? estudiantes.find((registro) => coincideConEstudiante(registro, estudiante)) || null
      : null;
  } catch (error) {
    console.warn('No se pudieron consultar los pagos del estudiante:', error);
    return null;
  }
};

const obtenerEstudianteSupabasePorId = async (id) => {
  try {
    const response = await window.apiFetch(`${API_STUDENTS}?id=${encodeURIComponent(id)}&t=${Date.now()}${parametrosAsistenciaEscolar()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (!response.ok) return null;
    const estudiantes = await response.json().catch(() => []);
    return Array.isArray(estudiantes)
      ? estudiantes.find((estudiante) => String(estudiante.id) === String(id)) || null
      : null;
  } catch (error) {
    console.warn('No se pudo consultar el estudiante por ID:', error);
    return null;
  }
};

const actualizarUrlEstudiante = (id) => {
  const url = new URL(window.location.href);
  url.pathname = `${PORTAL_BASE_PATH}/${encodeURIComponent(id)}`;
  window.history.replaceState({}, '', url);
};

const obtenerIdEstudianteDeUrl = () => {
  const segmento = window.location.pathname.slice(PORTAL_BASE_PATH.length).replace(/^\/+/, '').split('/')[0];
  return segmento ? decodeURIComponent(segmento) : '';
};

document.getElementById('loginEstudianteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const cedulaIngresada = document.getElementById('estudianteCedula').value;
  const botonSubmit = e.target.querySelector('button');
  const msjError = document.getElementById('errorMensaje');
  
  botonSubmit.textContent = "Buscando datos...";
  msjError.style.display = 'none';

  try {
    const estudianteSupabase = await obtenerEstudiantePagosBackend({ cedula: cedulaIngresada });
    if (!estudianteSupabase?.id) {
      msjError.textContent = '❌ Cédula no encontrada. Verifica los datos ingresados.';
      msjError.style.display = 'block';
      return;
    }

    let registroLegado = {};
    if (!tieneNotasDelModulo(estudianteSupabase)) {
      const notasLegadas = await obtenerNotasDeSheets();
      registroLegado = notasLegadas?.find((registro) => coincideConEstudiante(registro, estudianteSupabase)) || {};
    }
    const nombreKey = obtenerClaveEstudiante(registroLegado, 'nombre');
    const alumnoEncontrado = {
      ...registroLegado,
      ...estudianteSupabase,
      Nombre: estudianteSupabase.name || registroLegado[nombreKey] || '',
    };
    datosEstudianteActual = alumnoEncontrado;
    actualizarUrlEstudiante(estudianteSupabase.id);
    boletaAutorizadaActual = await verificarAutorizacionBoleta(datosEstudianteActual);
    mostrarDashboard();
    await renderizarReciboEstudiante();
    mostrarDocumento(boletaAutorizadaActual || puedeEditarPorcentajesAsistencia(datosEstudianteActual) ? 'boleta' : 'recibo');
  } catch (error) {
    console.error('No se pudo cargar el portal del estudiante:', error);
    msjError.textContent = '❌ No se pudieron cargar los datos del estudiante.';
    msjError.style.display = 'block';
  } finally {
    botonSubmit.textContent = 'Entrar';
  }
});

const cargarEstudianteDesdeUrl = async () => {
  const id = obtenerIdEstudianteDeUrl();
  if (!id) return;

  const landingView = document.getElementById('landingView');
  const loadingView = document.getElementById('portalLoading');
  const msjError = document.getElementById('errorMensaje');
  landingView.classList.add('hidden');
  loadingView.classList.remove('hidden');

  const mostrarError = (mensaje) => {
    loadingView.classList.add('hidden');
    landingView.classList.remove('hidden');
    landingView.style.display = '';
    msjError.textContent = mensaje;
    msjError.style.display = 'block';
  };

  if (new URLSearchParams(window.location.search).get('vistaAdmin') === 'boleta') {
    if (!obtenerUsuarioAutorizadoParaVistaAdministrativaBoleta()) {
      mostrarError('⚠️ Esta vista de boleta está restringida a Néstor y Control de Estudio.');
      return;
    }
    modoVistaAdministrativaBoleta = true;
  }

  try {
    const estudianteSupabase = await obtenerEstudianteSupabasePorId(id);
    if (!estudianteSupabase) {
      mostrarError('❌ No se encontró un estudiante con ese enlace.');
      return;
    }

    let registroLegado = {};
    if (!tieneNotasDelModulo(estudianteSupabase)) {
      const notasLegadas = await obtenerNotasDeSheets();
      registroLegado = notasLegadas?.find((registro) => coincideConEstudiante(registro, estudianteSupabase)) || {};
    }
    const nombreKey = obtenerClaveEstudiante(registroLegado, 'nombre');
    const alumnoEncontrado = {
      ...registroLegado,
      ...estudianteSupabase,
      Nombre: estudianteSupabase.name || registroLegado[nombreKey] || '',
    };
    datosEstudianteActual = alumnoEncontrado;
    boletaAutorizadaActual = await verificarAutorizacionBoleta(datosEstudianteActual);
    mostrarDashboard();
    await renderizarReciboEstudiante();
    mostrarDocumento(modoVistaAdministrativaBoleta || boletaAutorizadaActual || puedeEditarPorcentajesAsistencia(datosEstudianteActual) ? 'boleta' : 'recibo');
  } catch (error) {
    console.error('No se pudo cargar el estudiante desde el enlace:', error);
    mostrarError('❌ No se pudieron cargar los datos del estudiante.');
  }
};

cargarEstudianteDesdeUrl();

const mostrarDashboard = () => {
  const nombre = nombreCompletoMayusculas(datosEstudianteActual?.Nombre);
  const cedulaKey = obtenerClaveEstudiante(datosEstudianteActual, 'cedula');
  const cedula = String(datosEstudianteActual?.[cedulaKey] || '').trim().replace(/^V-?\s*/i, '');
  const nombreBoleta = document.getElementById('nombreCompletoDisplay');
  const cedulaBoleta = document.getElementById('cedulaDisplay');
  if (nombreBoleta) nombreBoleta.textContent = nombre;
  if (cedulaBoleta) cedulaBoleta.textContent = cedula ? `V-${cedula}` : '';
  renderizarBoletaEstudiante(datosEstudianteActual);
  document.getElementById('nombreAlumnoDisplay').textContent = nombre;
  document.getElementById('portalLoading').classList.add('hidden');
  document.getElementById('landingView').classList.add('hidden');
  document.getElementById('mainView').classList.remove('hidden');
  document.getElementById('mainView').style.display = '';
};

const cargarMaterialesEstudiante = async () => {
  const list = document.getElementById('studentMaterialsList');
  const year = Number(datosEstudianteActual?.year);
  if (!list) return;
  if (!Number.isInteger(year) || year < 1 || year > 5) {
    list.innerHTML = '<p class="student-material-empty">No se pudo determinar tu año escolar.</p>';
    return;
  }
  if (materialesEstudianteYear === year) return;

  list.innerHTML = '<p class="student-material-empty">Cargando materiales...</p>';
  try {
    const response = await fetch(`${API_MATERIALS}&year=${year}`, { cache: 'no-store' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'No se pudieron consultar los materiales.');
    const materials = Array.isArray(result.materials) ? result.materials : [];
    if (!materials.length) {
      list.innerHTML = '<p class="student-material-empty">Todavía no hay materiales disponibles para tu año.</p>';
      materialesEstudianteYear = year;
      return;
    }

    const groups = new Map();
    materials.forEach((material) => {
      const category = String(material.category || 'Otros');
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(material);
    });
    list.innerHTML = [...groups.entries()].map(([category, items]) => `
      <section class="student-material-group">
        <h3>${window.escapeHTML(category)}</h3>
        ${items.map((material) => `
          <article class="student-material-card">
            <div>
              <h4>${window.escapeHTML(material.title)}</h4>
              <p>${material.subject ? `Materia: ${window.escapeHTML(material.subject)} · ` : ''}${material.school_year === 'todos' ? 'Todos los años' : `${window.escapeHTML(material.school_year)}° Año`}</p>
              <p>Archivo: ${window.escapeHTML(material.file_name || '')}</p>
            </div>
            <div class="student-material-actions">
              <a href="${window.escapeHTML(material.view_url || '')}" target="_blank" rel="noopener noreferrer">Ver</a>
              <a href="${window.escapeHTML(material.download_url || '')}" target="_blank" rel="noopener noreferrer">Descargar</a>
            </div>
          </article>`).join('')}
      </section>`).join('');
    materialesEstudianteYear = year;
  } catch (error) {
    console.error('No se pudieron cargar los materiales académicos:', error);
    list.innerHTML = `<p class="student-material-empty">${window.escapeHTML(error.message || 'No se pudieron consultar los materiales.')}</p>`;
  }
};

const mostrarDocumento = (documento) => {
  if (documento === 'recibo' && datosEstudianteActual) {
    renderizarReciboEstudiante();
  }
  const puedeVerBoleta = modoVistaAdministrativaBoleta
    || boletaAutorizadaActual
    || puedeEditarPorcentajesAsistencia(datosEstudianteActual);
  const mostrarBoleta = documento === 'boleta' && puedeVerBoleta;
  const mostrarMaterial = documento === 'material';
  const mostrarRecibo = !mostrarBoleta && !mostrarMaterial;
  const boletaPanel = document.getElementById('boletaPanel');
  const reciboPanel = document.getElementById('reciboPanel');
  const materialPanel = document.getElementById('materialPanel');
  const tabBoleta = document.getElementById('tabBoleta');
  const tabRecibo = document.getElementById('tabRecibo');
  const tabMaterial = document.getElementById('tabMaterial');
  const boletaBloqueada = document.getElementById('boletaBloqueada');

  if (boletaPanel) boletaPanel.classList.toggle('hidden', !mostrarBoleta);
  if (reciboPanel) reciboPanel.classList.toggle('hidden', !mostrarRecibo);
  if (materialPanel) materialPanel.classList.toggle('hidden', !mostrarMaterial);
  if (tabBoleta) {
    tabBoleta.classList.toggle('active', mostrarBoleta);
    tabBoleta.style.display = puedeVerBoleta ? '' : 'none';
    tabBoleta.setAttribute('aria-selected', String(mostrarBoleta));
  }
  if (tabRecibo) {
    tabRecibo.classList.toggle('active', mostrarRecibo);
    tabRecibo.setAttribute('aria-selected', String(mostrarRecibo));
  }
  if (tabMaterial) {
    tabMaterial.classList.toggle('active', mostrarMaterial);
    tabMaterial.setAttribute('aria-selected', String(mostrarMaterial));
  }
  if (boletaBloqueada) boletaBloqueada.style.display = puedeVerBoleta ? 'none' : 'block';
  if (mostrarMaterial) cargarMaterialesEstudiante();
};
window.mostrarDocumento = mostrarDocumento;

// Reemplazar consulta de recibo de pagos
const renderizarReciboEstudiante = async () => {
  let estudianteBackend = null;
  let anoEstudiante = '';

  estudianteBackend = await obtenerEstudiantePagosBackend(datosEstudianteActual);
  if (estudianteBackend) anoEstudiante = estudianteBackend.year || '';

  const backendData = await obtenerEstadoGlobalBackend();

  if (!estudianteBackend && backendData && backendData.years) {
    Object.entries(backendData.years).some(([year, yearData]) => {
      const encontrado = (yearData.students || []).find(student => {
        return coincideConEstudiante(student, datosEstudianteActual);
      });
      if (encontrado) {
        estudianteBackend = encontrado;
        anoEstudiante = year;
        return true;
      }
      return false;
    });
  }

  const parsePayments = (val) => {
    if (!val) return {};
    if (typeof val === 'object' && !Array.isArray(val)) return { ...val };
    if (typeof val === 'string') {
      try {
        const parsed = JSON.parse(val);
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
      } catch {
        return {};
      }
    }
    return {};
  };

  const pagosRegistrados = parsePayments(estudianteBackend?.payments);

  const estadoPago = String(estudianteBackend?.paymentStatus ?? estudianteBackend?.payment_status ?? '').toLowerCase();
  const montoPago = normalizarMontoPago(estudianteBackend?.paidAmount ?? estudianteBackend?.paid_amount ?? 0);

  const pagos = Object.entries(pagosRegistrados)
    .filter(([, pago]) => pago && typeof pago === 'object')
    .map(([periodo, pago]) => ({
      periodo,
      status: String(pago.status || 'no_pago').toLowerCase(),
      amount: normalizarMontoPago(pago.amount ?? pago.monto ?? 0),
      date: pago.date || '',
    }));

  if (!pagos.length && (estadoPago === 'pago' || estadoPago === 'abono')) {
    pagos.push({
      periodo: 'actual',
      status: estadoPago,
      amount: montoPago,
      date: '',
    });
  }

  const pagosFiltrados = pagos
    .filter((pago) => pago.status === 'pago' || pago.status === 'abono')
    .sort((first, second) => {
      if (first.periodo === 'inscripcion') return second.periodo === 'inscripcion' ? 0 : -1;
      if (second.periodo === 'inscripcion') return 1;
      return String(first.date || '').localeCompare(String(second.date || ''));
    });

  const cedulaKey = obtenerClaveEstudiante(datosEstudianteActual, 'cedula');
  const obtenerMontoPago = (pago) => normalizarMontoPago(pago.amount) || (pago.status === 'pago' ? 30 : 0);
  const nombrePeriodo = periodo => PERIODOS_PAGO.find(item => item.id === periodo)?.label || periodo;

  document.getElementById('reciboEstudianteNombre').textContent = datosEstudianteActual.Nombre;
  document.getElementById('reciboEstudianteCedula').textContent = datosEstudianteActual[cedulaKey] || estudianteBackend?.cedula || 'No registrada';
  document.getElementById('reciboEstudianteAno').textContent = datosEstudianteActual[obtenerClaveEstudiante(datosEstudianteActual, 'ano')] || `${anoEstudiante}° Año`;

  document.getElementById('reciboEstudiantePagosBody').innerHTML = pagosFiltrados.length
    ? pagosFiltrados.map((pago) => {
      const montoPagado = obtenerMontoPago(pago);
      const montoAbono = pago.status === 'abono'
        ? `$${montoPagado.toFixed(2)} (Abono)`
        : '- (Pago completo)';
      return `<tr><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; color: #000000;">${nombrePeriodo(pago.periodo)}</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; color: #000000;">${pago.date || 'Sin fecha'}</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; color: #000000;">${montoAbono}</td><td class="recibo-amount">$${montoPagado.toFixed(2)}</td></tr>`;
    }).join('')
    : '<tr><td colspan="4" style="padding: 15px; text-align: center;">No hay pagos registrados.</td></tr>';

  const totalPagado = pagosFiltrados.reduce((total, pago) => total + obtenerMontoPago(pago), 0);
  document.getElementById('reciboEstudianteTotal').textContent = totalPagado.toFixed(2);
};

window.cerrarSesion = () => {
  datosEstudianteActual = null;
  boletaAutorizadaActual = false;
  modoEdicionPorcentajesAsistencia = false;
  const mainView = document.getElementById('mainView');
  const landingView = document.getElementById('landingView');
  const loginForm = document.getElementById('loginEstudianteForm');
  const cedulaInput = document.getElementById('estudianteCedula');
  const errorMensaje = document.getElementById('errorMensaje');

  window.history.replaceState({}, '', PORTAL_BASE_PATH);
  mainView.style.display = 'none';
  mainView.classList.add('hidden');
  landingView.classList.remove('hidden');
  landingView.style.display = 'flex';
  if (loginForm) loginForm.reset();
  if (errorMensaje) errorMensaje.style.display = 'none';
  document.getElementById('boletaBloqueada').style.display = 'none';
  landingView.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (cedulaInput) cedulaInput.focus();
};