const express = require('express');
const router = express.Router();
const Inventario = require('../models/Inventario');
const PrestamoInventario = require('../models/PrestamoInventario');
const Usuario = require('../models/Usuario');
const db = require('../db');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    isSuperAdmin,
    isAllFilter,
    getUserFraternidadId,
    resolveTargetFraternidadId,
    parseEsNacional,
    canAccessItem,
    canModifyItem
} = require('../utils/multiTenantFilter');
const { sanitizeDateField } = require('../utils/syncHermanoUsuario');
const { styleHeaderRow, formatDatePe } = require('../utils/excelStyle');

// Solo administradores pueden gestionar el inventario
const soloAdmin = [proteger, autorizarRoles('admin')];

function resolveScopedFraternidad(req) {
    if (isSuperAdmin(req.usuario)) {
        const qFrat = req.query?.fraternidadId || req.query?.fraternidad_id;
        return isAllFilter(qFrat) ? null : qFrat;
    }
    return getUserFraternidadId(req.usuario);
}

function applyInventarioScope(query, fratId, alias = '') {
    if (!fratId) return query;
    const prefix = alias ? `${alias}.` : '';
    return query.where(function () {
        this.where(`${prefix}fraternidad_id`, fratId).orWhere(`${prefix}es_nacional`, true);
    });
}

// @route   GET /api/inventario
// @desc    Obtener lista de artículos del inventario con sus préstamos activos y estadísticas
// @access  Private (Admin)
router.get('/', soloAdmin, async (req, res) => {
    try {
        const { categoria, estado, busqueda } = req.query;
        const fratId = resolveScopedFraternidad(req);

        let query = applyInventarioScope(db('inventario'), fratId);
        if (categoria && categoria !== 'todos') {
            query = query.where('categoria', categoria);
        }
        if (estado && estado !== 'todos') {
            query = query.where('estado', estado);
        }
        if (busqueda && busqueda.trim()) {
            const term = `%${busqueda.trim()}%`;
            query = query.where(function () {
                this.where('nombre', 'ilike', term)
                    .orWhere('codigo', 'ilike', term)
                    .orWhere('ubicacion', 'ilike', term);
            });
        }

        const rows = await query.orderBy('created_at', 'desc');
        const articulos = rows.map(r => Inventario.fromPostgres(r));

        // Obtener préstamos activos para los artículos prestados
        const articulosPrestadosIds = articulos.filter(a => a.estado === 'prestado').map(a => a.id);
        const prestamosActivosMap = new Map();

        if (articulosPrestadosIds.length > 0) {
            const prestamosActivos = await db('prestamos_inventario')
                .whereIn('articulo_id', articulosPrestadosIds)
                .where('estado', 'activo')
                .orderBy('fecha_prestamo', 'desc');

            const userIds = [...new Set(prestamosActivos.map(p => p.usuario_id).filter(Boolean))];
            const users = userIds.length > 0 ? await db('usuarios').whereIn('id', userIds) : [];
            const userMap = new Map(users.map(u => [u.id, {
                _id: u.id,
                id: u.id,
                nombre: u.nombre,
                apellido: u.apellido,
                telefono: u.telefono,
                foto: u.foto_url
            }]));

            for (const p of prestamosActivos) {
                if (!prestamosActivosMap.has(p.articulo_id)) {
                    prestamosActivosMap.set(p.articulo_id, {
                        ...p,
                        usuario: p.usuario_id ? userMap.get(p.usuario_id) : null
                    });
                }
            }
        }

        for (const a of articulos) {
            a.prestamoActivo = prestamosActivosMap.get(a.id) || null;
        }

        // Métricas rápidas
        const todosArticulos = await applyInventarioScope(db('inventario'), fratId).select('id', 'estado');
        const todayYmd = new Date().toISOString().split('T')[0];

        const countAtrasadosRes = await applyInventarioScope(
            db('prestamos_inventario as p').join('inventario as i', 'p.articulo_id', 'i.id'),
            fratId,
            'i'
        )
            .where('p.estado', 'activo')
            .where('p.fecha_devolucion_esperada', '<', todayYmd)
            .count('p.id as count')
            .first();

        const countHistorialRes = await applyInventarioScope(
            db('prestamos_inventario as p').join('inventario as i', 'p.articulo_id', 'i.id'),
            fratId,
            'i'
        )
            .count('p.id as count')
            .first();

        const stats = {
            total: todosArticulos.length,
            disponibles: todosArticulos.filter(a => a.estado === 'disponible').length,
            prestados: todosArticulos.filter(a => a.estado === 'prestado').length,
            mantenimiento: todosArticulos.filter(a => a.estado === 'mantenimiento').length,
            atrasados: parseInt(countAtrasadosRes?.count || 0),
            totalPrestamos: parseInt(countHistorialRes?.count || 0)
        };

        res.status(200).json({
            success: true,
            count: articulos.length,
            stats,
            articulos
        });
    } catch (error) {
        console.error('Error al obtener inventario:', error);
        res.status(500).json({ success: false, message: 'Error al obtener inventario', error: error.message });
    }
});

// @route   POST /api/inventario
// @desc    Crear un nuevo artículo en el inventario
// @access  Private (Admin)
router.post('/', soloAdmin, async (req, res) => {
    try {
        const { nombre, categoria, codigo, descripcion, ubicacion, foto, estado } = req.body;

        if (!nombre || !nombre.trim()) {
            return res.status(400).json({ success: false, message: 'El nombre del artículo es obligatorio.' });
        }

        const estadosValidos = ['disponible', 'prestado', 'mantenimiento'];
        const estadoFinal = estadosValidos.includes(estado) ? estado : 'disponible';

        const nuevoArticulo = await Inventario.create({
            nombre: nombre.trim(),
            categoria: categoria || 'otros',
            codigo: codigo ? codigo.trim() : null,
            descripcion: descripcion || '',
            ubicacion: ubicacion || '',
            foto: foto || null,
            estado: estadoFinal,
            fraternidadId: resolveTargetFraternidadId(req),
            esNacional: parseEsNacional(req),
            creadoPor: req.usuario.id || req.usuario._id
        });

        res.status(201).json({
            success: true,
            message: 'Artículo registrado exitosamente en el inventario',
            articulo: nuevoArticulo
        });
    } catch (error) {
        console.error('Error al crear artículo:', error);
        res.status(500).json({ success: false, message: 'Error al registrar artículo', error: error.message });
    }
});

// @route   PUT /api/inventario/:id
// @desc    Actualizar un artículo del inventario
// @access  Private (Admin)
router.put('/:id', soloAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { nombre, categoria, codigo, descripcion, ubicacion, estado, foto } = req.body;

        const articulo = await Inventario.findById(id);
        if (!articulo) {
            return res.status(404).json({ success: false, message: 'Artículo no encontrado.' });
        }
        if (!canModifyItem(req, articulo)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para editar este artículo.' });
        }

        const datosActualizados = {
            nombre: nombre ? nombre.trim() : articulo.nombre,
            categoria: categoria || articulo.categoria,
            codigo: codigo !== undefined ? (codigo ? codigo.trim() : null) : articulo.codigo,
            descripcion: descripcion !== undefined ? descripcion : articulo.descripcion,
            ubicacion: ubicacion !== undefined ? ubicacion : articulo.ubicacion,
            estado: estado || articulo.estado,
            foto: foto !== undefined ? foto : articulo.foto,
            updatedAt: new Date()
        };

        if (req.body.esNacional !== undefined || req.body.es_nacional !== undefined) {
            datosActualizados.esNacional = parseEsNacional(req);
        }

        const actualizado = await Inventario.findByIdAndUpdate(id, datosActualizados);

        res.status(200).json({
            success: true,
            message: 'Artículo actualizado correctamente',
            articulo: actualizado
        });
    } catch (error) {
        console.error('Error al actualizar artículo:', error);
        res.status(500).json({ success: false, message: 'Error al actualizar artículo', error: error.message });
    }
});

// @route   DELETE /api/inventario/:id
// @desc    Eliminar un artículo del inventario
// @access  Private (Admin)
router.delete('/:id', soloAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const articulo = await Inventario.findById(id);
        if (!articulo) {
            return res.status(404).json({ success: false, message: 'Artículo no encontrado.' });
        }
        if (!canModifyItem(req, articulo)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para eliminar este artículo.' });
        }

        await Inventario.findByIdAndDelete(id);

        res.status(200).json({
            success: true,
            message: 'Artículo eliminado correctamente del inventario'
        });
    } catch (error) {
        console.error('Error al eliminar artículo:', error);
        res.status(500).json({ success: false, message: 'Error al eliminar artículo', error: error.message });
    }
});

// @route   POST /api/inventario/:id/prestar
// @desc    Registrar préstamo de un artículo a un hermano o persona
// @access  Private (Admin)
router.post('/:id/prestar', soloAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { usuarioId, nombrePersona, telefonoContacto, fechaDevolucionEsperada, observacionesPrestamo } = req.body;

        const articulo = await Inventario.findById(id);
        if (!articulo) {
            return res.status(404).json({ success: false, message: 'Artículo no encontrado.' });
        }
        if (!canAccessItem(req, articulo, { allowNational: true })) {
            return res.status(403).json({ success: false, message: 'No tienes acceso a este artículo.' });
        }

        if (articulo.estado === 'prestado') {
            return res.status(400).json({ success: false, message: 'El artículo ya se encuentra prestado actualmente.' });
        }

        let nombrePrestamo = nombrePersona;
        let telefono = telefonoContacto;

        if (usuarioId) {
            const u = await Usuario.findById(usuarioId);
            if (u) {
                nombrePrestamo = `${u.nombre} ${u.apellido}`;
                telefono = telefono || u.telefono || u.contactoEmergencia;
            }
        }

        if (!nombrePrestamo && !usuarioId) {
            return res.status(400).json({ success: false, message: 'Debes indicar el hermano o persona que recibe el préstamo.' });
        }

        const fratId = articulo.fraternidadId || articulo.fraternidad_id || getUserFraternidadId(req.usuario);
        const parsedFechaDev = fechaDevolucionEsperada ? sanitizeDateField(fechaDevolucionEsperada) : null;

        const nuevoPrestamo = await PrestamoInventario.create({
            articuloId: id,
            fraternidadId: fratId,
            usuarioId: usuarioId || null,
            nombrePersona: String(nombrePrestamo || 'Hermano').trim(),
            telefonoContacto: telefono || '',
            fechaPrestamo: new Date(),
            fechaDevolucionEsperada: parsedFechaDev,
            estado: 'activo',
            observacionesPrestamo: observacionesPrestamo || '',
            registradoPor: req.usuario.id || req.usuario._id
        });

        await Inventario.findByIdAndUpdate(id, {
            estado: 'prestado',
            updatedAt: new Date()
        });

        res.status(201).json({
            success: true,
            message: `Préstamo registrado a nombre de ${nombrePrestamo}`,
            prestamo: nuevoPrestamo
        });
    } catch (error) {
        console.error('Error al registrar préstamo:', error);
        res.status(500).json({ success: false, message: 'Error al registrar préstamo', error: error.message });
    }
});

// @route   POST /api/inventario/:id/devolver
// @desc    Registrar devolución de un artículo prestado
// @access  Private (Admin)
router.post('/:id/devolver', soloAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { observacionesDevolucion } = req.body;

        const articulo = await Inventario.findById(id);
        if (!articulo) {
            return res.status(404).json({ success: false, message: 'Artículo no encontrado.' });
        }
        if (!canAccessItem(req, articulo, { allowNational: true })) {
            return res.status(403).json({ success: false, message: 'No tienes acceso a este artículo.' });
        }

        const prestamoActivo = await db('prestamos_inventario')
            .where('articulo_id', id)
            .where('estado', 'activo')
            .orderBy('fecha_prestamo', 'desc')
            .first();

        if (prestamoActivo) {
            await db('prestamos_inventario')
                .where('id', prestamoActivo.id)
                .update({
                    estado: 'devuelto',
                    fecha_devolucion_real: new Date(),
                    observaciones_devolucion: observacionesDevolucion || '',
                    updated_at: new Date()
                });
        }

        const articuloActualizado = await Inventario.findByIdAndUpdate(id, {
            estado: 'disponible',
            updatedAt: new Date()
        });

        res.status(200).json({
            success: true,
            message: 'Devolución registrada exitosamente. Artículo ahora disponible.',
            articulo: articuloActualizado
        });
    } catch (error) {
        console.error('Error al registrar devolución:', error);
        res.status(500).json({ success: false, message: 'Error al registrar devolución', error: error.message });
    }
});

// @route   GET /api/inventario/exportar/excel
// @desc    Exportar catálogo de bienes e historial de préstamos a Excel (.xlsx)
// @access  Private (Admin)
router.get('/exportar/excel', soloAdmin, async (req, res) => {
    try {
        const fratId = resolveScopedFraternidad(req);

        const articuloRows = await applyInventarioScope(db('inventario'), fratId).orderBy('nombre', 'asc');
        const prestamoRows = await applyInventarioScope(
            db('prestamos_inventario as p')
                .join('inventario as i', 'p.articulo_id', 'i.id')
                .leftJoin('usuarios as u', 'p.usuario_id', 'u.id')
                .leftJoin('usuarios as reg', 'p.registrado_por', 'reg.id'),
            fratId,
            'i'
        )
            .select(
                'p.*',
                'i.nombre as articulo_nombre',
                'i.categoria as articulo_categoria',
                'i.codigo as articulo_codigo',
                'u.nombre as usuario_nombre',
                'u.apellido as usuario_apellido',
                'u.telefono as usuario_telefono',
                'reg.nombre as registrador_nombre',
                'reg.apellido as registrador_apellido'
            )
            .orderBy('p.fecha_prestamo', 'desc');

        const activeLoanByArticle = new Map();
        for (const p of prestamoRows) {
            if (p.estado === 'activo' && !activeLoanByArticle.has(p.articulo_id)) {
                activeLoanByArticle.set(p.articulo_id, p);
            }
        }

        const ESTADO_LABELS = {
            disponible: 'Disponible',
            prestado: 'En Préstamo',
            mantenimiento: 'Mantenimiento',
            baja: 'Dado de baja'
        };

        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        const catalogSheet = workbook.addWorksheet('Catálogo de Bienes');
        const loansSheet = workbook.addWorksheet('Historial de Préstamos');

        catalogSheet.columns = [
            { header: 'Código', key: 'codigo', width: 14 },
            { header: 'Nombre del Bien', key: 'nombre', width: 32 },
            { header: 'Categoría', key: 'categoria', width: 18 },
            { header: 'Estado', key: 'estado', width: 16 },
            { header: 'Ubicación', key: 'ubicacion', width: 24 },
            { header: 'Responsable Actual', key: 'responsable', width: 26 },
            { header: 'Devolución Esperada', key: 'devolucion', width: 18 },
            { header: 'Descripción', key: 'descripcion', width: 36 },
        ];
        styleHeaderRow(catalogSheet);

        const counts = { disponible: 0, prestado: 0, mantenimiento: 0, otro: 0 };

        for (const r of articuloRows) {
            const loan = activeLoanByArticle.get(r.id);
            const responsable = loan
                ? (`${loan.usuario_nombre || ''} ${loan.usuario_apellido || ''}`.trim() || loan.nombre_persona || '')
                : '';

            if (r.estado === 'disponible') counts.disponible += 1;
            else if (r.estado === 'prestado') counts.prestado += 1;
            else if (r.estado === 'mantenimiento') counts.mantenimiento += 1;
            else counts.otro += 1;

            catalogSheet.addRow({
                codigo: r.codigo || '—',
                nombre: r.nombre,
                categoria: r.categoria || 'otros',
                estado: ESTADO_LABELS[r.estado] || r.estado,
                ubicacion: r.ubicacion || 'Sin especificar',
                responsable: responsable || '—',
                devolucion: loan ? formatDatePe(loan.fecha_devolucion_esperada) : '—',
                descripcion: r.descripcion || ''
            });
        }

        catalogSheet.addRow({});
        const resumenRow = catalogSheet.addRow({
            nombre: `TOTAL BIENES: ${articuloRows.length}`,
            estado: `Disp: ${counts.disponible} · Prést: ${counts.prestado} · Mant: ${counts.mantenimiento}`
        });
        resumenRow.font = { bold: true };

        loansSheet.columns = [
            { header: 'Artículo', key: 'articulo', width: 28 },
            { header: 'Código', key: 'codigo', width: 14 },
            { header: 'Categoría', key: 'categoria', width: 16 },
            { header: 'Hermano / Responsable', key: 'responsable', width: 26 },
            { header: 'Teléfono', key: 'telefono', width: 15 },
            { header: 'Fecha Préstamo', key: 'fechaPrestamo', width: 16 },
            { header: 'Devolución Esperada', key: 'fechaEsperada', width: 18 },
            { header: 'Fecha Devuelto', key: 'fechaReal', width: 16 },
            { header: 'Estado', key: 'estado', width: 14 },
            { header: 'Observaciones', key: 'obs', width: 34 },
        ];
        styleHeaderRow(loansSheet);

        for (const p of prestamoRows) {
            const responsable = `${p.usuario_nombre || ''} ${p.usuario_apellido || ''}`.trim() || p.nombre_persona || 'Sin asignar';
            const obs = [p.observaciones_prestamo, p.observaciones_devolucion].filter(Boolean).join(' | ');
            loansSheet.addRow({
                articulo: p.articulo_nombre,
                codigo: p.articulo_codigo || '—',
                categoria: p.articulo_categoria || '',
                responsable,
                telefono: p.usuario_telefono || p.telefono_contacto || '',
                fechaPrestamo: formatDatePe(p.fecha_prestamo),
                fechaEsperada: formatDatePe(p.fecha_devolucion_esperada),
                fechaReal: formatDatePe(p.fecha_devolucion_real),
                estado: p.estado === 'activo' ? 'En préstamo' : 'Devuelto',
                obs
            });
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Inventario_JUFRA.xlsx');

        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('Error al exportar inventario:', error);
        res.status(500).json({ success: false, message: 'Error al exportar inventario' });
    }
});

// @route   GET /api/inventario/prestamos/historial
// @desc    Historial de todos los préstamos
// @access  Private (Admin)
router.get('/prestamos/historial', soloAdmin, async (req, res) => {
    try {
        const fratId = resolveScopedFraternidad(req);

        let query = applyInventarioScope(
            db('prestamos_inventario as p')
                .join('inventario as i', 'p.articulo_id', 'i.id')
                .leftJoin('usuarios as u', 'p.usuario_id', 'u.id')
                .leftJoin('usuarios as reg', 'p.registrado_por', 'reg.id'),
            fratId,
            'i'
        ).select(
            'p.*',
            'i.nombre as articulo_nombre',
            'i.categoria as articulo_categoria',
            'i.codigo as articulo_codigo',
            'i.foto_url as articulo_foto',
            'u.nombre as usuario_nombre',
            'u.apellido as usuario_apellido',
            'u.foto_url as usuario_foto',
            'reg.nombre as registrador_nombre',
            'reg.apellido as registrador_apellido'
        );

        const rows = await query.orderBy('p.fecha_prestamo', 'desc').limit(100);

        res.status(200).json({
            success: true,
            count: rows.length,
            prestamos: rows
        });
    } catch (error) {
        console.error('Error al obtener historial de préstamos:', error);
        res.status(500).json({ success: false, message: 'Error al obtener historial', error: error.message });
    }
});

module.exports = router;
