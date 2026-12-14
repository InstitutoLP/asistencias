// CONFIGURACIÓN DE ENLACES
const API_SYNC_STATE = window.APP_CONFIG.api.syncState;
const API_STUDENTS = window.APP_CONFIG.api.students;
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
let boletaEdicionActiva = false;
let materialesEstudianteYear = null;
const CEDULA_ESTUDIANTE_PORCENTAJES_EDITABLES = '36704008';
const USUARIO_EDITOR_PORCENTAJES = '14965485';
const NOMBRE_EDITOR_PORCENTAJES = ['andy', 'suarez'];
const MATERIAS_EXCLUIDAS_DE_GRAFICAS = new Set([
  'orientacion-convivencia',
  'crp',
  'frances',
]);

const normalizarTexto = (texto) => texto ? String(texto).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim() : "";
const normalizarCedula = (cedula) => String(cedula || '').trim().toUpperCase().replace(/\D/g, '') || String(cedula || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
const nombreCompletoMayusculas = (nombre) => String(nombre || '').trim().replace(/\s+/g, ' ').toUpperCase();
const normalizarClaveMateria = (materia) => normalizarTexto(materia).replace(/[^a-z0-9]/g, '');
const obtenerNotasMateria = (estudiante, subjectId) => {
  const grades = estudiante?.grades;
  if (!grades || typeof grades !== 'object' || Array.isArray(grades)) return undefined;
  if (Object.prototype.hasOwnProperty.call(grades, subjectId)) return grades[subjectId];

  const displayLabel = window.REPORT_SUBJECT_DISPLAY?.[subjectId]?.label;
  const aliases = {
    'orientacion-convivencia': ['orientacion'],
  };
  const acceptedKeys = new Set([
    subjectId,
    displayLabel,
    ...(aliases[subjectId] || []),
  ].filter(Boolean).map(normalizarClaveMateria));
  const matchingKey = Object.keys(grades).find((key) => acceptedKeys.has(normalizarClaveMateria(key)));
  return matchingKey ? grades[matchingKey] : undefined;
};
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

const normalizarNota = (valor) => {
  if (valor === null || valor === undefined || valor === '') return null;
  const nota = Number(String(valor).replace(',', '.'));
  return Number.isFinite(nota) ? nota : null;
};

const formatearNotaFinalCualitativa = (valor) => {
  const nota = normalizarNota(valor);
  if (nota === null) return '-';
  const notaRedondeada = Math.round(nota);
  if (notaRedondeada >= 19 && notaRedondeada <= 20) return 'A';
  if (notaRedondeada >= 16 && notaRedondeada <= 18) return 'B';
  if (notaRedondeada >= 13 && notaRedondeada <= 15) return 'C';
  if (notaRedondeada >= 10 && notaRedondeada <= 12) return 'D';
  if (notaRedondeada >= 1 && notaRedondeada <= 9) return 'E';
  return '-';
};

const extraerValorColumnaBase = (estudiante, subjectId, lapso) => {
  const grades = obtenerNotasMateria(estudiante, subjectId);
  if (lapso === 'Final') {
    const definitiva = window.calculateDefinitiveGrade(grades);
    if (definitiva) return definitiva.roundedGrade;
    const savedFinal = normalizarNota(grades?.Final);
    if (savedFinal !== null) return savedFinal;
    return '-';
  } else if (grades && Object.prototype.hasOwnProperty.call(grades, lapso)) {
    return normalizarNota(grades[lapso]);
  }

  return '-';
};

const tieneNotasPorLapso = (grades) => ['1er', '2do', '3er'].some((period) => (
  normalizarNota(grades?.[period]) !== null
));

const obtenerNotaFrancesCombinada = (estudiante, period) => {
  const notaFrances = normalizarNota(extraerValorColumnaBase(estudiante, 'frances', period));
  const notaCRP = normalizarNota(extraerValorColumnaBase(estudiante, 'crp', period));
  if (notaFrances === null && notaCRP === null) return null;
  return ((notaFrances ?? 1) + (notaCRP ?? 1)) / 2;
};

const extraerValorColumna = (estudiante, subjectId, lapso) => {
  const notasCRP = obtenerNotasMateria(estudiante, 'crp');
  if (
    subjectId !== 'frances'
    || Number(estudiante?.year) !== 3
    || !tieneNotasPorLapso(notasCRP)
  ) {
    return extraerValorColumnaBase(estudiante, subjectId, lapso);
  }

  if (lapso === 'Final') {
    const notasCombinadas = Object.fromEntries(
      ['1er', '2do', '3er'].map((period) => [period, obtenerNotaFrancesCombinada(estudiante, period)]),
    );
    return window.calculateDefinitiveGrade(notasCombinadas)?.roundedGrade ?? '-';
  }

  const notaCombinada = obtenerNotaFrancesCombinada(estudiante, lapso);
  return notaCombinada === null ? '-' : notaCombinada;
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
    totals[id] = {
      absences: lapso.absences,
      classes: lapso.total,
      absenceHours: lapso.absenceHours,
      totalHours: lapso.totalHours,
    };
    Object.entries(lapso.bySubject).forEach(([subjectId, counts]) => {
      bySubject[subjectId] = bySubject[subjectId] || {};
      bySubject[subjectId][id] = {
        absences: counts.absences,
        classes: counts.total,
        attendanceHours: counts.attendanceHours,
        absenceHours: counts.absenceHours,
        totalHours: counts.totalHours,
      };
    });
  });
  return { totals, bySubject };
};

const combinarInasistenciasFrancesCRP = (inasistenciasPorMateria) => Object.fromEntries(
  ATTENDANCE_CALCULATIONS.lapses.map(({ id }) => {
    const frances = inasistenciasPorMateria.frances?.[id] || {
      absences: 0, classes: 0, attendanceHours: 0, absenceHours: 0, totalHours: 0,
    };
    const crp = inasistenciasPorMateria.crp?.[id] || {
      absences: 0, classes: 0, attendanceHours: 0, absenceHours: 0, totalHours: 0,
    };
    return [id, {
      absences: frances.absences + crp.absences,
      classes: frances.classes + crp.classes,
      attendanceHours: frances.attendanceHours + crp.attendanceHours,
      absenceHours: frances.absenceHours + crp.absenceHours,
      totalHours: frances.totalHours + crp.totalHours,
    }];
  }),
);

const formatearPorcentajeInasistencia = ({ absenceHours, totalHours }) => (
  totalHours ? `${Math.round((absenceHours / totalHours) * 100)}%` : '-'
);

const noHanIniciadoLapsosPosteriores = () => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return ATTENDANCE_CALCULATIONS.lapses.slice(1).every(({ start }) => today < start);
};

const formatearPromedioPorcentajeInasistencia = (estudiante, inasistencias, materias, periodo) => {
  if (!materias.length) return '-';
  const periodoCalculado = periodo === '1er' && noHanIniciadoLapsosPosteriores()
    ? 'total'
    : periodo;

  let tienePorcentajes = false;
  const sumaPorcentajes = materias.reduce((total, subjectId) => {
    const override = obtenerPorcentajeAsistenciaOverride(estudiante, subjectId, periodoCalculado);
    if (override !== null) {
      tienePorcentajes = true;
      return total + Number(override.toFixed(1));
    }

    const registros = inasistencias.bySubject[subjectId] || {};
    const conteo = periodoCalculado === 'total'
      ? Object.values(registros).reduce((sum, lapso) => ({
        absenceHours: sum.absenceHours + lapso.absenceHours,
        totalHours: sum.totalHours + lapso.totalHours,
      }), { absenceHours: 0, totalHours: 0 })
      : registros[periodo] || { absenceHours: 0, totalHours: 0 };

    if (!conteo.totalHours) return total;
    tienePorcentajes = true;
    return total + Number(((conteo.absenceHours / conteo.totalHours) * 100).toFixed(1));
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

const agregarCeldaPorcentajeAsistencia = (
  row,
  estudiante,
  subjectId,
  period,
  calculado,
  editorPeriod = period,
) => {
  const cell = row.tagName === 'TD' ? row : row.insertCell();
  if (subjectId === 'frances') cell.classList.add('frances-attendance-percentage');
  const override = obtenerPorcentajeAsistenciaOverride(estudiante, subjectId, period);
  const porcentaje = override === null ? calculado : formatearPorcentajeManual(override);
  cell.textContent = porcentaje;
  cell.dataset.boletaAttendanceSubject = subjectId;
  cell.dataset.boletaAttendancePeriod = editorPeriod;
  const calculatedValue = Number.parseFloat(calculado);
  cell.dataset.boletaAttendanceValue = override === null
    ? (Number.isFinite(calculatedValue) ? String(calculatedValue) : '')
    : String(override);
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

  const esMateriaCualitativa = ['crp', 'frances', 'orientacion-convivencia'].includes(subjectId);
  ['1er', '2do', '3er', 'Final'].forEach((period) => {
    const value = extraerValorColumna(estudiante, subjectId, period);
    const cell = row.insertCell();
    cell.textContent = esMateriaCualitativa
      ? formatearNotaFinalCualitativa(value)
      : formatearNota(value);
    aplicarEstiloNotaBaja(cell, value);
    if (period !== 'Final') {
      cell.dataset.boletaGradeSubject = subjectId;
      cell.dataset.boletaGradePeriod = period;
      const savedGrade = normalizarNota(obtenerNotasMateria(estudiante, subjectId)?.[period]);
      cell.dataset.boletaGradeValue = savedGrade === null ? '' : String(savedGrade);
    }
  });
  const inasistencias = inasistenciasPorMateria[subjectId];
  const totalInasistencias = ['1er', '2do', '3er'].reduce((total, period) => ({
    absenceHours: total.absenceHours + (inasistencias?.[period]?.absenceHours || 0),
    totalHours: total.totalHours + (inasistencias?.[period]?.totalHours || 0),
  }), { absenceHours: 0, totalHours: 0 });
  const puedeUsarTotalEnPrimerLapso = noHanIniciadoLapsosPosteriores();
  ['1er', '2do', '3er'].forEach((period) => {
    const periodoPorcentaje = period === '1er' && puedeUsarTotalEnPrimerLapso
      ? 'total'
      : period;
    const conteo = periodoPorcentaje === 'total'
      ? totalInasistencias
      : inasistencias?.[period] || { absenceHours: 0, totalHours: 0 };
    const calculado = formatearPorcentajeInasistencia(conteo);
    agregarCeldaPorcentajeAsistencia(
      row,
      estudiante,
      subjectId,
      periodoPorcentaje,
      calculado,
      period,
    );
  });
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
  const materiasOriginales = window.REPORT_SUBJECT_IDS_BY_YEAR[year] || [];
  const participacionOriginal = window.REPORT_PARTICIPATION_IDS_BY_YEAR[year] || [];
  const materiasCombinadas = year === 3 ? new Set(['crp', 'frances']) : new Set();
  const materias = materiasOriginales.filter((subjectId) => !materiasCombinadas.has(subjectId));
  const participacion = participacionOriginal.filter((subjectId) => !materiasCombinadas.has(subjectId));
  if (year === 3) participacion.push('frances');
  const materiasPromedioInasistencia = [...new Set([...materias, ...participacion])];
  const cuerpo = document.getElementById('tablaNotasBody');
  const pieTabla = document.getElementById('tablaNotasFooter');
  const filaPromedio = pieTabla?.querySelector('.row-promedio');
  const materiasPlan = [...new Set([
    ...materiasOriginales,
    'orientacion-convivencia',
    'frances',
  ])].map((id) => ({ id }));
  const inasistencias = calcularInasistencias(estudiante);
  if (year === 3) {
    inasistencias.bySubject.frances = combinarInasistenciasFrancesCRP(inasistencias.bySubject);
  }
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
      cell.textContent = formatearPromedioPorcentajeInasistencia(
        estudiante,
        inasistencias,
        materiasPromedioInasistencia,
        period,
      );
    }
  });
  const totalCell = document.getElementById('inasTotal');
  if (totalCell) {
    totalCell.textContent = formatearPromedioPorcentajeInasistencia(
      estudiante,
      inasistencias,
      materiasPromedioInasistencia,
      'total',
    );
  }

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
  renderizarGraficos(materiasGrafico, estudiante, estudiante, estudiante);
};

const setBoletaEditorStatus = (message, isError = false) => {
  const status = document.getElementById('boletaEditorStatus');
  if (!status) return;
  status.textContent = message;
  status.style.color = isError ? '#b91c1c' : '#334155';
};

const setBoletaEditMode = (enabled) => {
  if (!modoVistaAdministrativaBoleta || !obtenerUsuarioAutorizadoParaVistaAdministrativaBoleta()) return;
  boletaEdicionActiva = enabled;
  if (!enabled) {
    renderizarBoletaEstudiante(datosEstudianteActual);
    document.getElementById('btnEditarBoleta').hidden = false;
    document.getElementById('btnGuardarEdicionBoleta').hidden = true;
    document.getElementById('btnCancelarEdicionBoleta').hidden = true;
    document.getElementById('btnDescargarBoleta').disabled = false;
    setBoletaEditorStatus('');
    return;
  }

  document.querySelectorAll('[data-boleta-grade-subject], [data-boleta-attendance-subject]').forEach((cell) => {
    const isGrade = Boolean(cell.dataset.boletaGradeSubject);
    const input = document.createElement('input');
    input.className = 'boleta-edit-input';
    input.type = 'number';
    input.min = isGrade ? '1' : '0';
    input.max = isGrade ? '20' : '100';
    input.step = isGrade ? '0.01' : '0.1';
    input.setAttribute('aria-label', isGrade
      ? `Nota ${cell.dataset.boletaGradeSubject} ${cell.dataset.boletaGradePeriod}`
      : `Inasistencia ${cell.dataset.boletaAttendanceSubject} ${cell.dataset.boletaAttendancePeriod}`);
    input.value = isGrade ? cell.dataset.boletaGradeValue : cell.dataset.boletaAttendanceValue;
    cell.replaceChildren(input);
    if (!isGrade) {
      input.addEventListener('input', () => {
        if (!noHanIniciadoLapsosPosteriores()
          || !['1er', 'total'].includes(cell.dataset.boletaAttendancePeriod)) return;
        const pairedPeriod = cell.dataset.boletaAttendancePeriod === '1er' ? 'total' : '1er';
        const pairedCell = Array.from(cell.parentElement.cells).find((candidate) => (
          candidate.dataset.boletaAttendanceSubject === cell.dataset.boletaAttendanceSubject
          && candidate.dataset.boletaAttendancePeriod === pairedPeriod
        ));
        const pairedInput = pairedCell?.querySelector('input');
        if (pairedInput) pairedInput.value = input.value;
      });
    }
  });

  document.getElementById('btnEditarBoleta').hidden = enabled;
  document.getElementById('btnGuardarEdicionBoleta').hidden = !enabled;
  document.getElementById('btnCancelarEdicionBoleta').hidden = !enabled;
  document.getElementById('btnDescargarBoleta').disabled = enabled;
  if (!enabled) setBoletaEditorStatus('');
};

window.activarEdicionBoleta = () => {
  if (!modoVistaAdministrativaBoleta || !datosEstudianteActual) return;
  setBoletaEditorStatus('');
  setBoletaEditMode(true);
};

window.cancelarEdicionBoleta = () => {
  if (!boletaEdicionActiva) return;
  setBoletaEditMode(false);
};

window.guardarEdicionBoleta = async () => {
  if (!boletaEdicionActiva || !datosEstudianteActual?.id) return;

  const gradeInputs = Array.from(document.querySelectorAll('[data-boleta-grade-subject] input'));
  const attendanceInputs = Array.from(document.querySelectorAll('[data-boleta-attendance-subject] input'));
  const grades = JSON.parse(JSON.stringify(datosEstudianteActual.grades || {}));
  const overrides = JSON.parse(JSON.stringify(obtenerPorcentajesAsistenciaOverride(datosEstudianteActual)));
  const validationError = (inputs, min, max, label) => inputs.find((input) => {
    if (input.validity.badInput) {
      setBoletaEditorStatus(`Ingresa un valor numérico válido para ${label.toLowerCase()}.`, true);
      input.focus();
      return true;
    }
    if (!input.value.trim()) return false;
    const value = Number(input.value);
    if (Number.isFinite(value) && value >= min && value <= max) return false;
    setBoletaEditorStatus(`${label} debe estar entre ${min} y ${max}.`, true);
    input.focus();
    return true;
  });

  if (validationError(gradeInputs, 1, 20, 'La nota')) return;
  if (validationError(attendanceInputs, 0, 100, 'El porcentaje de inasistencia')) return;

  gradeInputs.forEach((input) => {
    const cell = input.closest('[data-boleta-grade-subject]');
    const subjectId = cell.dataset.boletaGradeSubject;
    const period = cell.dataset.boletaGradePeriod;
    grades[subjectId] = grades[subjectId] || {};
    grades[subjectId][period] = input.value.trim() ? Number(input.value) : null;
  });
  attendanceInputs.forEach((input) => {
    const cell = input.closest('[data-boleta-attendance-subject]');
    const subjectId = cell.dataset.boletaAttendanceSubject;
    const period = cell.dataset.boletaAttendancePeriod;
    overrides[subjectId] = overrides[subjectId] || {};
    if (input.value.trim()) {
      overrides[subjectId][period] = Number(input.value);
    } else {
      delete overrides[subjectId][period];
      if (!Object.keys(overrides[subjectId]).length) delete overrides[subjectId];
    }
  });
  if (noHanIniciadoLapsosPosteriores()) {
    Object.keys(overrides).forEach((subjectId) => {
      const firstPeriod = overrides[subjectId]?.['1er'];
      const total = overrides[subjectId]?.total;
      if (firstPeriod !== undefined) overrides[subjectId].total = firstPeriod;
      else if (total !== undefined) overrides[subjectId]['1er'] = total;
    });
  }

  const saveButton = document.getElementById('btnGuardarEdicionBoleta');
  saveButton.disabled = true;
  setBoletaEditorStatus('Guardando cambios...');
  try {
    const activeUser = JSON.parse(sessionStorage.getItem('activeUser') || 'null');
    const response = await window.apiFetch(API_STUDENTS, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: datosEstudianteActual.id,
        grades,
        attendancePercentageOverrides: overrides,
        reportCardEdit: true,
        actorName: activeUser?.name || activeUser?.username || '',
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Error ${response.status} al guardar la boleta.`);
    datosEstudianteActual = { ...datosEstudianteActual, ...result };
    setBoletaEditMode(false);
    setBoletaEditorStatus('Cambios guardados.');
  } catch (error) {
    console.error('No se pudo guardar la boleta:', error);
    setBoletaEditorStatus(error.message || 'No se pudieron guardar los cambios.', true);
  } finally {
    saveButton.disabled = false;
  }
};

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
              padding: 0,
              font: { size: 6 },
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

    const alumnoEncontrado = {
      ...estudianteSupabase,
      Nombre: estudianteSupabase.name || '',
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

    const alumnoEncontrado = {
      ...estudianteSupabase,
      Nombre: estudianteSupabase.name || '',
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
  if (!mostrarBoleta && boletaEdicionActiva) setBoletaEditMode(false);
  const boletaPanel = document.getElementById('boletaPanel');
  const boletaEditorToolbar = document.getElementById('boletaEditorToolbar');
  const reciboPanel = document.getElementById('reciboPanel');
  const materialPanel = document.getElementById('materialPanel');
  const tabBoleta = document.getElementById('tabBoleta');
  const tabRecibo = document.getElementById('tabRecibo');
  const tabMaterial = document.getElementById('tabMaterial');
  const boletaBloqueada = document.getElementById('boletaBloqueada');

  if (boletaPanel) boletaPanel.classList.toggle('hidden', !mostrarBoleta);
  if (boletaEditorToolbar) {
    boletaEditorToolbar.hidden = !(mostrarBoleta
      && modoVistaAdministrativaBoleta
      && obtenerUsuarioAutorizadoParaVistaAdministrativaBoleta());
  }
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
  boletaEdicionActiva = false;
  modoVistaAdministrativaBoleta = false;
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