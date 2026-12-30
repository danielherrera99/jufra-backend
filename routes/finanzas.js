const express = require('express');
const router = express.Router();
const Finanza = require('../models/Finanza');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    buildMultiTenantFilter,
    resolveTargetFraternidadId,
    parseEsNacional,
    canAccessItem,
    canModifyItem
} = require('../utils/multiTenantFilter');
const { sanitizeDateField } = require('../utils/syncHermanoUsuario');
const { styleHeaderRow, formatDatePe } = require('../utils/excelStyle');

const CATEGORIA_LABELS = {
    diezmo: 'Aporte Fraterno',
    donacion: 'Donación',
    actividad: 'Actividades Pro-Fondos',
    compras: 'Compras',
    servicios: 'Servicios',
    otros: 'Otros'
};

// Obtener todas las finanzas y el balance
router.get('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: true });

        const transacciones = await Finanza.find(filtro).sort({ fecha: -1, created_at: -1 }).populate('registradoPor');

        let ingresosTotales = 0;
        let egresosTotales = 0;

        transacciones.forEach(t => {
            const val = parseFloat(t.monto) || 0;
            if (t.tipo === 'ingreso') {
                ingresosTotales += val;
            } else if (t.tipo === 'egreso') {
                egresosTotales += val;
            }
        });

        const saldo = ingresosTotales - egresosTotales;

        res.json({
            success: true,
            data: transacciones,
            resumen: {
                ingresosTotales,
                egresosTotales,
                saldo
            }
        });
    } catch (error) {
        console.error('Error al obtener finanzas:', error);
        res.status(500).json({ success: false, message: 'Error al obtener registros de finanzas' });
    }
});

// Exportar a Excel
router.get('/exportar/excel', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const filtro = buildMultiTenantFilter(req, {}, { allowNational: true });

        const transacciones = await Finanza.find(filtro).sort({ fecha: -1, created_at: -1 }).populate('registradoPor');
        
        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Movimientos');
        const categoriaSheet = workbook.addWorksheet('Resumen por Categoría');

        worksheet.columns = [
            { header: 'Fecha', key: 'fecha', width: 15 },
            { header: 'Tipo', key: 'tipo', width: 10 },
            { header: 'Categoría', key: 'categoria', width: 24 },
            { header: 'Descripción', key: 'descripcion', width: 40 },
            { header: 'Monto (S/)', key: 'monto', width: 15 },
            { header: 'Registrado Por', key: 'registrado', width: 25 },
        ];
        styleHeaderRow(worksheet);

        let ingresos = 0;
        let egresos = 0;
        const categoriaMap = new Map();

        transacciones.forEach(t => {
            const dateStr = formatDatePe(t.fecha);
            const val = parseFloat(t.monto) || 0;
            const catLabel = CATEGORIA_LABELS[t.categoria] || t.categoria || 'Otros';

            worksheet.addRow({
                fecha: dateStr,
                tipo: t.tipo === 'ingreso' ? 'Ingreso' : 'Egreso',
                categoria: catLabel,
                descripcion: t.descripcion,
                monto: val,
                registrado: t.registradoPor ? t.registradoPor.nombreCompleto : 'Desconocido'
            });

            if (!categoriaMap.has(catLabel)) {
                categoriaMap.set(catLabel, { categoria: catLabel, ingresos: 0, egresos: 0, movimientos: 0 });
            }
            const catAgg = categoriaMap.get(catLabel);
            catAgg.movimientos += 1;

            if (t.tipo === 'ingreso') {
                ingresos += val;
                catAgg.ingresos += val;
            } else {
                egresos += val;
                catAgg.egresos += val;
            }
        });

        // Fila de total
        worksheet.addRow({});
        worksheet.addRow({ descripcion: 'TOTAL INGRESOS', monto: ingresos }).font = { bold: true };
        worksheet.addRow({ descripcion: 'TOTAL EGRESOS', monto: egresos }).font = { bold: true };
        worksheet.addRow({ descripcion: 'SALDO ACTUAL', monto: ingresos - egresos }).font = { bold: true };

        categoriaSheet.columns = [
            { header: 'Categoría', key: 'categoria', width: 26 },
            { header: 'Movimientos', key: 'movimientos', width: 14 },
            { header: 'Ingresos (S/)', key: 'ingresos', width: 16 },
            { header: 'Egresos (S/)', key: 'egresos', width: 16 },
            { header: 'Balance Neto (S/)', key: 'balance', width: 18 },
        ];
        styleHeaderRow(categoriaSheet);

        Array.from(categoriaMap.values())
            .sort((a, b) => a.categoria.localeCompare(b.categoria, 'es'))
            .forEach((cat) => {
                categoriaSheet.addRow({
                    categoria: cat.categoria,
                    movimientos: cat.movimientos,
                    ingresos: Number(cat.ingresos.toFixed(2)),
                    egresos: Number(cat.egresos.toFixed(2)),
                    balance: Number((cat.ingresos - cat.egresos).toFixed(2))
                });
            });

        categoriaSheet.addRow({});
        categoriaSheet.addRow({
            categoria: 'TOTAL GENERAL',
            movimientos: transacciones.length,
            ingresos: Number(ingresos.toFixed(2)),
            egresos: Number(egresos.toFixed(2)),
            balance: Number((ingresos - egresos).toFixed(2))
        }).font = { bold: true };

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Finanzas_JUFRA.xlsx');

        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('Error al exportar finanzas:', error);
        res.status(500).json({ success: false, message: 'Error al exportar registros' });
    }
});

// Obtener una transacción específica
router.get('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const transaccion = await Finanza.findById(req.params.id).populate('registradoPor');
        if (!transaccion) {
            return res.status(404).json({ success: false, message: 'Registro no encontrado' });
        }
        if (!canAccessItem(req, transaccion, { allowNational: true })) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para ver este registro' });
        }
        res.json({ success: true, data: transaccion });
    } catch (error) {
        console.error('Error al obtener finanza por ID:', error);
        res.status(500).json({ success: false, message: 'Error al obtener registro' });
    }
});

// Crear un nuevo registro financiero
router.post('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { tipo, monto, fecha, descripcion, categoria, comprobante_url, comprobanteUrl } = req.body;
        
        if (!tipo || monto === undefined || monto === '' || !descripcion) {
            return res.status(400).json({ success: false, message: 'Faltan campos obligatorios' });
        }

        const parsedFecha = fecha ? (sanitizeDateField(fecha) || new Date()) : new Date();
        const targetFraternidadId = resolveTargetFraternidadId(req);
        const esNacional = parseEsNacional(req);

        const nuevaFinanza = await Finanza.create({
            tipo,
            monto: parseFloat(monto),
            fecha: parsedFecha,
            descripcion: String(descripcion).trim(),
            categoria: categoria || 'otros',
            comprobante_url: (comprobante_url ?? comprobanteUrl) || null,
            registrado_por: req.usuario.id,
            fraternidadId: targetFraternidadId,
            esNacional
        });

        const transaccionCompletada = await Finanza.findById(nuevaFinanza.id).populate('registradoPor');

        res.status(201).json({ success: true, data: transaccionCompletada });
    } catch (error) {
        console.error('Error al crear finanza:', error);
        res.status(500).json({ success: false, message: 'Error al registrar finanza' });
    }
});

// Actualizar un registro financiero
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const { tipo, monto, fecha, descripcion, categoria, comprobante_url, comprobanteUrl } = req.body;
        
        const transaccion = await Finanza.findById(req.params.id);
        if (!transaccion) {
            return res.status(404).json({ success: false, message: 'Registro no encontrado' });
        }
        if (!canModifyItem(req, transaccion)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para editar este registro' });
        }

        const rawComprobante = comprobante_url !== undefined ? comprobante_url : comprobanteUrl;
        const datosActualizados = {
            tipo: tipo || transaccion.tipo,
            monto: monto !== undefined && monto !== '' ? parseFloat(monto) : transaccion.monto,
            fecha: fecha !== undefined ? (sanitizeDateField(fecha) || transaccion.fecha) : transaccion.fecha,
            descripcion: descripcion !== undefined ? String(descripcion).trim() : transaccion.descripcion,
            categoria: categoria || transaccion.categoria,
            comprobante_url: rawComprobante !== undefined ? (rawComprobante || null) : transaccion.comprobante_url,
            updatedAt: new Date()
        };

        if (req.body.esNacional !== undefined || req.body.es_nacional !== undefined) {
            datosActualizados.esNacional = parseEsNacional(req);
        }

        const transaccionActualizada = await Finanza.findByIdAndUpdate(req.params.id, datosActualizados);
        const transaccionCompletada = await Finanza.findById(transaccionActualizada.id).populate('registradoPor');

        res.json({ success: true, data: transaccionCompletada });
    } catch (error) {
        console.error('Error al actualizar finanza:', error);
        res.status(500).json({ success: false, message: 'Error al actualizar registro' });
    }
});

// Eliminar un registro financiero
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const transaccion = await Finanza.findById(req.params.id);
        if (!transaccion) {
            return res.status(404).json({ success: false, message: 'Registro no encontrado' });
        }
        if (!canModifyItem(req, transaccion)) {
            return res.status(403).json({ success: false, message: 'No tienes permiso para eliminar este registro' });
        }

        await Finanza.findByIdAndDelete(req.params.id);
        res.json({ success: true, message: 'Registro financiero eliminado' });
    } catch (error) {
        console.error('Error al eliminar finanza:', error);
        res.status(500).json({ success: false, message: 'Error al eliminar registro' });
    }
});

module.exports = router;
