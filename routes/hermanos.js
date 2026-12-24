const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const Usuario = require('../models/Usuario');
const Fraternidad = require('../models/Fraternidad');
const { proteger, autorizarRoles } = require('../middleware/auth');
const {
    isSuperAdmin: checkSuperAdmin,
    isAllFilter,
    getUserFraternidadId
} = require('../utils/multiTenantFilter');

const ROLES_NACIONALES = ['superadmin', 'admin_nacional'];

function canTouchTargetHermano(req, target) {
    if (!target) return false;
    if (checkSuperAdmin(req.usuario)) return true;

    const targetRole = String(target.rol || '').toLowerCase();
    if (ROLES_NACIONALES.includes(targetRole)) return false;

    const userFrat = getUserFraternidadId(req.usuario);
    const targetFrat = target.fraternidadId || target.fraternidad_id;
    if (userFrat && targetFrat && String(userFrat) !== String(targetFrat)) {
        return false;
    }
    return true;
}

// @route   GET /api/hermanos
// @desc    Obtener todos los hermanos
// @access  Private
router.get('/', proteger, async (req, res) => {
    try {
        let query = { activo: true };

        // Si es admin o consejo, permitir ver inactivos/pendientes
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const esAdmin = esSuperAdmin ||
            req.usuario.rol === 'admin' ||
            req.usuario.rol === 'consejo' ||
            ['coordinador', 'vice-coordinador', 'secretario', 'tesorero', 'formador', 'animador'].includes(req.usuario.cargo);

        if (esAdmin) {
            if (req.query.todos === 'true') {
                query = {};
            } else if (req.query.pendientes === 'true') {
                query = { activo: false };
            }
        }

        // Filtro Multi-Tenant por fraternidad
        if (esSuperAdmin) {
            if (req.query.fraternidadId && req.query.fraternidadId !== 'all-peru' && req.query.fraternidadId !== 'all') {
                query.fraternidadId = req.query.fraternidadId;
            }
        } else {
            const fratId = req.usuario.fraternidadId || req.usuario.fraternidad_id;
            if (fratId) {
                query.fraternidadId = fratId;
            }
        }

        const rawHermanos = await Usuario.find(query)
            .select('-password')
            .sort({ nombre: 1 });

        const hermanos = (esAdmin && req.query.pendientes === 'true')
            ? rawHermanos.filter((h) => !['revocado', 'rechazado'].includes(String(h.estadoAcceso || h.estado_acceso || '').toLowerCase()))
            : (esAdmin && req.query.todos === 'true')
                ? rawHermanos.filter((h) => !['revocado', 'rechazado'].includes(String(h.estadoAcceso || h.estado_acceso || '').toLowerCase()))
                : rawHermanos;

        res.status(200).json({
            success: true,
            count: hermanos.length,
            hermanos
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener hermanos',
            error: error.message
        });
    }
});

// @route   GET /api/hermanos/:id
// @desc    Obtener un hermano por ID
// @access  Private
router.get('/:id', proteger, async (req, res) => {
    try {
        const hermano = await Usuario.findById(req.params.id).select('-password');

        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Hermano no encontrado'
            });
        }

        if (!checkSuperAdmin(req.usuario)) {
            const userFrat = getUserFraternidadId(req.usuario);
            const targetFrat = hermano.fraternidadId || hermano.fraternidad_id;
            if (userFrat && targetFrat && String(userFrat) !== String(targetFrat)) {
                return res.status(403).json({
                    success: false,
                    message: 'No tienes permiso para ver hermanos de otra fraternidad'
                });
            }
        }

        res.status(200).json({
            success: true,
            hermano
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener hermano',
            error: error.message
        });
    }
});

// @route   POST /api/hermanos
// @desc    Crear un hermano directamente desde el panel administrativo
// @access  Private (Admin/Consejo)
router.post('/', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const {
            nombre, apellido, username, email, password, telefono,
            rol, cargo, etapaFormacion, etapa_formacion,
            nombreContactoEmergencia, contactoEmergencia, activo
        } = req.body;

        if (!nombre || !apellido || !username) {
            return res.status(400).json({
                success: false,
                message: 'Nombre, apellido y nombre de usuario son requeridos'
            });
        }

        const cleanUsername = String(username).trim();
        const cleanEmail = email && String(email).trim() !== '' ? String(email).trim() : undefined;

        const orConditions = [{ username: cleanUsername }];
        if (cleanEmail) orConditions.push({ email: cleanEmail });

        const existe = await Usuario.findOne({ $or: orConditions });
        if (existe) {
            return res.status(400).json({
                success: false,
                message: existe.username === cleanUsername
                    ? 'El nombre de usuario ya está en uso'
                    : 'El correo electrónico ya está registrado'
            });
        }

        let targetFratId = esSuperAdmin
            ? (req.body.fraternidadId || req.body.fraternidad_id || req.query.fraternidadId || req.usuario.fraternidadId || req.usuario.fraternidad_id)
            : (req.usuario.fraternidadId || req.usuario.fraternidad_id);

        if (!targetFratId || targetFratId === 'all-peru' || targetFratId === 'all') {
            const pomalca = await Fraternidad.findOne({ nombre: 'JUFRA POMALCA' });
            if (pomalca) targetFratId = pomalca._id || pomalca.id;
        }

        const initialPassword = (password && String(password).trim().length >= 6)
            ? String(password).trim()
            : 'jufra1234';

        const nuevoHermano = await Usuario.create({
            nombre: String(nombre).trim(),
            apellido: String(apellido).trim(),
            username: cleanUsername,
            email: cleanEmail,
            password: initialPassword,
            telefono: telefono || '',
            rol: rol || 'miembro',
            cargo: cargo || 'ninguno',
            etapaFormacion: etapaFormacion || etapa_formacion || 'aspirante',
            nombreContactoEmergencia: nombreContactoEmergencia || '',
            contactoEmergencia: contactoEmergencia || '',
            activo: activo !== undefined ? Boolean(activo) : true,
            fraternidadId: targetFratId
        });

        const qrData = JSON.stringify({
            id: nuevoHermano._id,
            nombre: nuevoHermano.nombreCompleto || `${nuevoHermano.nombre} ${nuevoHermano.apellido}`,
            username: nuevoHermano.username
        });
        nuevoHermano.codigoQR = await QRCode.toDataURL(qrData);
        await nuevoHermano.save();

        const hermanoResp = await Usuario.findById(nuevoHermano._id).select('-password');
        res.status(201).json({
            success: true,
            message: 'Hermano creado exitosamente',
            hermano: hermanoResp
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al crear hermano',
            error: error.message
        });
    }
});

// @route   PUT /api/hermanos/:id
// @desc    Actualizar información de un hermano
// @access  Private (Admin/Consejo)
router.put('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const esSuperAdmin = req.usuario.rol === 'superadmin' || req.usuario.rol === 'admin_nacional';
        const camposPermitidos = [
            'nombre', 'apellido', 'telefono', 'fechaNacimiento',
            'fechaIngreso', 'fechaPromesa', 'rol', 'cargo',
            'foto', 'activo', 'username', 'password', 'email',
            'etapaFormacion', 'etapa_formacion',
            'nombreContactoEmergencia', 'contactoEmergencia'
        ];

        // Solo Super Admin puede reasignar a un hermano de fraternidad
        if (esSuperAdmin) {
            camposPermitidos.push('fraternidadId', 'fraternidad_id');
        }

        let hermano = await Usuario.findById(req.params.id);

        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Hermano no encontrado'
            });
        }

        if (!canTouchTargetHermano(req, hermano)) {
            return res.status(403).json({
                success: false,
                message: 'No tienes permiso para modificar cuentas de otra fraternidad o nivel nacional.'
            });
        }

        const callerRole = String(req.usuario.rol || '').toLowerCase();
        const isCallerAdmin = esSuperAdmin || callerRole === 'admin';
        if (!isCallerAdmin && String(hermano.rol || '').toLowerCase() === 'admin') {
            return res.status(403).json({
                success: false,
                message: 'Solo un Administrador puede modificar cuentas de Administrador.'
            });
        }

        if (req.body.rol !== undefined) {
            const requestedRol = String(req.body.rol || '').toLowerCase().trim();
            if (!esSuperAdmin && ROLES_NACIONALES.includes(requestedRol)) {
                return res.status(403).json({
                    success: false,
                    message: 'No puedes asignar roles nacionales.'
                });
            }
            if (!isCallerAdmin && requestedRol === 'admin' && String(hermano.rol || '').toLowerCase() !== 'admin') {
                return res.status(403).json({
                    success: false,
                    message: 'Solo un Administrador puede otorgar el rol de Administrador.'
                });
            }
        }

        camposPermitidos.forEach(campo => {
            const valor = req.body[campo];
            if (valor !== undefined) {
                // Si es password, solo actualizar si tiene contenido y longitud válida
                if (campo === 'password') {
                    if (valor && valor.trim().length >= 6) {
                        hermano[campo] = valor;
                    }
                    return;
                }

                // Campos obligatorios: no permitir vacíos
                if (['nombre', 'apellido', 'username'].includes(campo) && (!valor || valor.trim() === '')) {
                    return;
                }

                // Campos opcionales: permitir vacíos (convertir a null si es fecha o string vacío)
                if (['fechaNacimiento', 'fechaIngreso', 'fechaPromesa', 'email'].includes(campo)) {
                    if (valor === '' || valor === null) {
                        if (campo === 'email') {
                            hermano[campo] = undefined;
                        } else {
                            hermano[campo] = null;
                        }
                    } else {
                        hermano[campo] = valor;
                    }
                } else {
                    // Otros campos (telefono, rol, cargo, email, etc.)
                    hermano[campo] = valor;
                }
            }
        });

        // Sincronizar campos duplicados camelCase/snake_case para que BaseModel.toPostgres persista siempre el valor actualizado
        if (req.body.etapaFormacion !== undefined || req.body.etapa_formacion !== undefined) {
            const nuevaEtapa = req.body.etapaFormacion ?? req.body.etapa_formacion;
            hermano.etapaFormacion = nuevaEtapa;
            hermano.etapa_formacion = nuevaEtapa;
        }
        if (esSuperAdmin && (req.body.fraternidadId !== undefined || req.body.fraternidad_id !== undefined)) {
            const nuevaFrat = req.body.fraternidadId ?? req.body.fraternidad_id;
            hermano.fraternidadId = nuevaFrat;
            hermano.fraternidad_id = nuevaFrat;
        }

        await hermano.save();

        // Devolver hermano sin password
        hermano = await Usuario.findById(req.params.id).select('-password');

        // Sincronizar cambios hacia historial_hermanos si está vinculado
        const { syncUsuarioToHistorial } = require('../utils/syncHermanoUsuario');
        await syncUsuarioToHistorial(hermano);

        // Sincronizar pase de Google Wallet si el hermano ya lo tenía guardado
        try {
            const fratIdSync = hermano?.fraternidadId || hermano?.fraternidad_id;
            const frat = fratIdSync ? await Fraternidad.findById(fratIdSync) : null;
            const { syncGoogleWalletObject } = require('../utils/googleWallet');
            await syncGoogleWalletObject({ usuario: hermano, fraternidad: frat });
        } catch (_) {
            // No bloquear la actualización del hermano si Google Wallet no está configurado
        }

        res.status(200).json({
            success: true,
            message: 'Hermano actualizado exitosamente',
            hermano
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al actualizar hermano',
            error: error.message
        });
    }
});

// @route   GET /api/hermanos/aniversarios/proximos
// @desc    Obtener próximos aniversarios (ingreso y promesa)
// @access  Private
router.get('/aniversarios/proximos', proteger, async (req, res) => {
    try {
        const hoy = new Date();

        const queryAniv = { activo: true };
        if (checkSuperAdmin(req.usuario)) {
            const qFrat = req.query?.fraternidadId;
            if (!isAllFilter(qFrat)) queryAniv.fraternidadId = qFrat;
        } else {
            const userFrat = getUserFraternidadId(req.usuario);
            if (userFrat) queryAniv.fraternidadId = userFrat;
        }

        const hermanos = await Usuario.find(queryAniv).select('-password');

        const aniversarios = hermanos.map(hermano => {
            const aniversariosHermano = [];

            // Aniversario de ingreso
            if (hermano.fechaIngreso) {
                const fechaIngreso = new Date(hermano.fechaIngreso);
                const mesIngreso = fechaIngreso.getMonth();
                const diaIngreso = fechaIngreso.getDate();

                aniversariosHermano.push({
                    hermano: {
                        id: hermano._id,
                        nombre: hermano.nombreCompleto,
                        foto: hermano.foto
                    },
                    tipo: 'ingreso',
                    fecha: new Date(hoy.getFullYear(), mesIngreso, diaIngreso),
                    años: hoy.getFullYear() - fechaIngreso.getFullYear()
                });
            }

            // Aniversario de promesa
            if (hermano.fechaPromesa) {
                const fechaPromesa = new Date(hermano.fechaPromesa);
                const mesPromesa = fechaPromesa.getMonth();
                const diaPromesa = fechaPromesa.getDate();

                aniversariosHermano.push({
                    hermano: {
                        id: hermano._id,
                        nombre: hermano.nombreCompleto,
                        foto: hermano.foto
                    },
                    tipo: 'promesa',
                    fecha: new Date(hoy.getFullYear(), mesPromesa, diaPromesa),
                    años: hoy.getFullYear() - fechaPromesa.getFullYear()
                });
            }

            return aniversariosHermano;
        }).flat();

        // Filtrar próximos 30 días
        const proximos = aniversarios.filter(aniv => {
            const diff = aniv.fecha - hoy;
            return diff >= 0 && diff <= 30 * 24 * 60 * 60 * 1000;
        }).sort((a, b) => a.fecha - b.fecha);

        res.status(200).json({
            success: true,
            count: proximos.length,
            aniversarios: proximos
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener aniversarios',
            error: error.message
        });
    }
});

// @route   DELETE /api/hermanos/:id
// @desc    Eliminar hermano (Si está pendiente: hard delete. Si está activo: soft delete)
// @access  Private (Admin/Consejo)
router.delete('/:id', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const hermano = await Usuario.findById(req.params.id);

        if (!hermano) {
            return res.status(404).json({
                success: false,
                message: 'Hermano no encontrado'
            });
        }

        const selfId = req.usuario._id || req.usuario.id;
        if (String(hermano._id || hermano.id) === String(selfId)) {
            return res.status(400).json({
                success: false,
                message: 'No puedes revocar ni eliminar tu propia cuenta mientras estás conectado.'
            });
        }

        if (!canTouchTargetHermano(req, hermano)) {
            return res.status(403).json({
                success: false,
                message: 'No tienes permiso para eliminar cuentas de otra fraternidad o nivel nacional.'
            });
        }

        const callerRole = String(req.usuario.rol || '').toLowerCase();
        if (!checkSuperAdmin(req.usuario) && callerRole !== 'admin' && String(hermano.rol || '').toLowerCase() === 'admin') {
            return res.status(403).json({
                success: false,
                message: 'Solo un Administrador puede revocar cuentas de Administrador.'
            });
        }

        // Si el usuario ya está inactivo (pendiente), eliminarlo físicamente
        if (!hermano.activo) {
            await Usuario.findByIdAndDelete(req.params.id);
            return res.status(200).json({
                success: true,
                message: 'Solicitud rechazada y eliminada permanentemente'
            });
        }

        // Si el usuario está activo, desactivarlo (soft delete) sin reaparecer en pendientes
        hermano.activo = false;
        hermano.estadoAcceso = 'revocado';
        await hermano.save();

        res.status(200).json({
            success: true,
            message: 'Hermano desactivado exitosamente'
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar hermano',
            error: error.message
        });
    }
});

// @route   GET /api/hermanos/comunicacion/historial
// @desc    Obtener historial de comunicados y avisos Wallet enviados
// @access  Private (Admin/Consejo)
router.get('/comunicacion/historial', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const db = require('../db');
        const { isSuperAdmin, isAllFilter, getUserFraternidadId } = require('../utils/multiTenantFilter');

        const esSuper = isSuperAdmin(req.usuario);
        const qFrat = req.query?.fraternidadId;
        const targetFratId = esSuper
            ? (!isAllFilter(qFrat) ? qFrat : null)
            : getUserFraternidadId(req.usuario);

        let query = db('comunicaciones_historial as c')
            .leftJoin('usuarios as u', 'c.enviado_por', 'u.id')
            .select(
                'c.*',
                'u.nombre as autor_nombre',
                'u.apellido as autor_apellido'
            );

        if (targetFratId) {
            query = query.where(function () {
                this.where('c.fraternidad_id', targetFratId).orWhere('c.es_nacional', true);
            });
        }

        const historial = await query.orderBy('c.created_at', 'desc').limit(40);
        res.json({ success: true, historial });
    } catch (error) {
        console.error('Error al obtener historial de comunicación:', error);
        res.status(500).json({ success: false, message: 'Error al obtener historial' });
    }
});

// @route   POST /api/hermanos/comunicacion/masivo
// @desc    Enviar correos masivos o individuales a la fraternidad/externos
// @access  Private (Admin/Consejo)
router.post('/comunicacion/masivo', proteger, autorizarRoles('admin', 'consejo'), async (req, res) => {
    try {
        const db = require('../db');
        const { isSuperAdmin, isAllFilter, getUserFraternidadId, parseEsNacional, resolveTargetFraternidadId } = require('../utils/multiTenantFilter');
        const { filtro, asunto, mensaje, correoManual, usuarioId, resumenAudiencia } = req.body;

        if (!asunto || !mensaje) {
            return res.status(400).json({ success: false, message: 'Asunto y mensaje son requeridos.' });
        }

        const esNacional = parseEsNacional(req);
        const esSuper = isSuperAdmin(req.usuario);
        const qFrat = req.body?.fraternidadId || req.query?.fraternidadId;
        const scopeFratId = esNacional && esSuper
            ? null
            : (esSuper ? (!isAllFilter(qFrat) ? qFrat : null) : getUserFraternidadId(req.usuario));

        let destinatarios = [];

        // Caso 1: Correo manual externo
        if (filtro === 'manual' && correoManual) {
            destinatarios = [{ email: correoManual.trim().toLowerCase(), name: 'Invitado Externo' }];
        }
        // Caso 2: Un solo hermano específico
        else if (filtro === 'individual' && usuarioId) {
            const u = await Usuario.findById(usuarioId).select('nombre email');
            if (!u || !u.email) {
                return res.status(400).json({ success: false, message: 'El usuario seleccionado no existe o no tiene correo registrado.' });
            }
            destinatarios = [{ email: u.email, name: u.nombre }];
        }
        // Caso 3: Filtro grupal (Todos, Rol, Etapa)
        else {
            let q = db('usuarios').where('activo', true).whereNotNull('email').where('email', '<>', '');
            if (scopeFratId) {
                q = q.where('fraternidad_id', scopeFratId);
            }
            if (filtro && filtro !== 'todos') {
                if (['admin', 'consejo', 'miembro'].includes(filtro)) {
                    q = q.where('rol', filtro);
                } else if (filtro === 'aspirante') {
                    q = q.where('etapa_formacion', 'aspirante');
                } else if (filtro === 'iniciado') {
                    q = q.whereIn('etapa_formacion', ['iniciado', 'iniciacion']);
                } else if (filtro === 'en_formacion') {
                    q = q.whereIn('etapa_formacion', ['en_formacion', 'aceptado', 'aceptacion']);
                } else if (filtro === 'promesado') {
                    q = q.whereIn('etapa_formacion', ['promesado', 'comprometido', 'compromiso']);
                }
            }

            const usuarios = await q.select('nombre', 'email');
            if (usuarios.length === 0) {
                return res.status(400).json({ success: false, message: 'No se encontraron destinatarios con correo registrado para este filtro.' });
            }
            destinatarios = usuarios.map(u => ({ email: u.email, name: u.nombre }));
        }

        const escapeHtml = (value) => String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        let fratNombre = 'JUFRA Pomalca';
        const targetFratId = esNacional ? null : resolveTargetFraternidadId(req);
        if (targetFratId) {
            try {
                const fratRow = await db('fraternidades').where('id', targetFratId).select('nombre').first();
                if (fratRow?.nombre) {
                    const cleanName = fratRow.nombre.trim();
                    fratNombre = cleanName.toUpperCase().startsWith('JUFRA') ? cleanName : `JUFRA ${cleanName}`;
                }
            } catch (fErr) {}
        }

        const emailUser = String(process.env.EMAIL_USER || 'jufrapomalca@gmail.com').trim();
        const emailPass = process.env.EMAIL_PASS ? String(process.env.EMAIL_PASS).replace(/\s+/g, '') : '';
        const portalUrl = (process.env.FRONTEND_URL || 'https://jufrapomalca.vercel.app').replace(/\/+$/, '');
        const logoUrl = `${portalUrl}/logo_jufra.png`;
        const whatsappUrl = `https://wa.me/51981574685?text=${encodeURIComponent(`¡Paz y bien! Respondo al comunicado "${String(asunto).trim()}" de ${esNacional ? 'JUFRA Perú' : fratNombre}.`)}`;
        const currentYear = new Date().getFullYear();
        const fechaFormateada = new Date().toLocaleDateString('es-ES', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            timeZone: 'America/Lima'
        });

        const accentStripeColor = esNacional ? '#1D4ED8' : '#C2410C';
        const badgeBgColor = esNacional ? '#1E3A8A' : '#7C2D12';
        const badgeTextColor = esNacional ? '#DBEAFE' : '#FCD34D';
        const alcanceTexto = esNacional
            ? 'COMUNICADO NACIONAL · JUFRA PERÚ'
            : `COMUNICADO LOCAL · ${fratNombre.toUpperCase()}`;
        const remitenteTexto = esNacional
            ? 'Consejo Nacional · JUFRA Perú'
            : `Consejo Local · ${fratNombre}`;

        const nombreDestinatario = destinatarios.length === 1
            ? (destinatarios[0].name || 'hermano(a)')
            : 'hermanos(as)';

        const parrafos = String(mensaje)
            .replace(/\r\n/g, '\n')
            .trim()
            .split(/\n{2,}/)
            .filter(Boolean);

        const mensajeHtml = (parrafos.length > 0 ? parrafos : [String(mensaje)])
            .map((p) => `<p class="email-body" style="margin:0 0 14px; font-size:14.5px; line-height:1.65; color:#4A392F;">${escapeHtml(p).replace(/\n/g, '<br />')}</p>`)
            .join('\n              ');

        const asuntoEscapado = escapeHtml(String(asunto).trim());
        const nombreEscapado = escapeHtml(nombreDestinatario);
        const alcanceEscapado = escapeHtml(alcanceTexto);
        const remitenteEscapado = escapeHtml(remitenteTexto);
        const headerBrandEscapado = escapeHtml(esNacional ? 'JUFRA Perú' : fratNombre);

        const htmlContent = `
<!DOCTYPE html>
<html lang="es" xml:lang="es" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Language" content="es" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>${asuntoEscapado} - JUFRA</title>
  <style>
    @media (prefers-color-scheme: dark) {
      .email-bg { background-color: #140E0B !important; }
      .email-card { background-color: #211814 !important; border-color: #3B2C24 !important; }
      .email-title { color: #FAF5EF !important; }
      .email-body { color: #D8C9BC !important; }
      .email-muted { color: #A89688 !important; }
      .email-callout { background-color: #281C15 !important; }
      .email-footer { background-color: #1A120E !important; border-top-color: #33251D !important; }
      .email-wa-btn { background-color: #14291D !important; border-color: #1F5135 !important; color: #86EFAC !important; }
    }
    @media only screen and (max-width: 600px) {
      .email-pad { padding: 24px 20px !important; }
      .email-header-pad { padding: 24px 20px !important; }
      .email-headline { font-size: 20px !important; }
      .email-cta { display: block !important; text-align: center !important; }
    }
  </style>
</head>
<body class="email-bg" style="margin:0; padding:0; background-color:#F4EEE7; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing:antialiased;">
  <div style="display:none; font-size:1px; color:#F4EEE7; line-height:1px; max-height:0; max-width:0; opacity:0; overflow:hidden; mso-hide:all;">
    Comunicado oficial de JUFRA: ${asuntoEscapado}. Ábrelo para leer el mensaje completo del Consejo.
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-bg" style="width:100%; background-color:#F4EEE7;">
    <tr>
      <td align="center" style="padding:36px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-card" style="max-width:580px; width:100%; margin:0 auto; background-color:#FFFFFF; border:1px solid #E7DDD2; border-radius:16px; overflow:hidden; box-shadow:0 12px 32px -18px rgba(28,18,12,0.22);">

          <tr>
            <td style="height:4px; line-height:4px; font-size:4px; background-color:${accentStripeColor};">&nbsp;</td>
          </tr>

          <tr>
            <td class="email-header-pad" style="background-color:#1A100B; padding:26px 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="middle" width="54">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td align="center" style="width:46px; height:46px; background-color:#FFFFFF; border-radius:12px; padding:5px;">
                          <img src="${logoUrl}" width="36" height="36" alt="Escudo JUFRA Pomalca" style="display:block; width:36px; height:36px; object-fit:contain; border:0;" />
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td valign="middle" style="padding-left:6px;">
                    <p style="margin:0 0 2px; font-size:17px; line-height:1.2; font-weight:800; color:#FFFFFF; letter-spacing:-0.01em;">
                      ${headerBrandEscapado}
                    </p>
                    <p style="margin:0; font-size:10.5px; line-height:1.3; font-weight:700; color:#F59E0B; letter-spacing:0.12em; text-transform:uppercase;">
                      Juventud Franciscana del Perú
                    </p>
                  </td>
                </tr>
              </table>

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;">
                <tr>
                  <td style="background-color:${badgeBgColor}; border-radius:999px; padding:5px 12px;">
                    <p style="margin:0; font-size:10px; line-height:1.2; font-weight:800; letter-spacing:0.11em; color:${badgeTextColor}; text-transform:uppercase;">
                      ${alcanceEscapado}
                    </p>
                  </td>
                  <td style="padding-left:10px;">
                    <p style="margin:0; font-size:11.5px; color:#C4B5A8;">
                      ${fechaFormateada}
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td class="email-pad" style="padding:32px 34px 28px;">
              <h1 class="email-title email-headline" style="margin:0 0 18px; font-size:23px; line-height:1.28; font-weight:800; color:#1C120C; letter-spacing:-0.015em;">
                ${asuntoEscapado}
              </h1>

              <p class="email-body" style="margin:0 0 14px; font-size:14.5px; line-height:1.65; color:#4A392F;">
                ¡Paz y bien, <strong class="email-title" style="color:#1C120C;">${nombreEscapado}</strong>!
              </p>

              ${mensajeHtml}

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; margin-top:24px; padding-top:18px; border-top:1px solid #EDE4DA;">
                <tr>
                  <td>
                    <p class="email-muted" style="margin:0 0 3px; font-size:12px; color:#7C6557;">
                      Con cariño fraterno en San Francisco y Santa Clara,
                    </p>
                    <p class="email-title" style="margin:0; font-size:14px; font-weight:800; color:#1C120C;">
                      ${remitenteEscapado}
                    </p>
                  </td>
                </tr>
              </table>

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px; width:100%;">
                <tr>
                  <td>
                    <a href="${portalUrl}" target="_blank" rel="noopener noreferrer" class="email-cta" style="display:inline-block; padding:11px 22px; font-size:13px; font-weight:700; color:#FFFFFF; background-color:#C2410C; border-radius:10px; text-decoration:none; margin-right:8px; margin-bottom:8px;">
                      Ir al Portal Fraterno
                    </a>
                    <a href="${whatsappUrl}" target="_blank" rel="noopener noreferrer" class="email-wa-btn email-cta" style="display:inline-block; padding:10px 18px; font-size:12.5px; font-weight:700; color:#15803D; background-color:#F0FDF4; border:1px solid #BBF7D0; border-radius:10px; text-decoration:none; margin-bottom:8px;">
                      Responder por WhatsApp
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td align="center" class="email-footer" style="background-color:#FAF7F2; border-top:1px solid #EDE4DA; padding:18px 24px;">
              <p class="email-body" style="margin:0 0 4px; font-size:12px; line-height:1.4; font-weight:600; color:#4A392F;">
                Parroquia María del Perpetuo Socorro · Pomalca, Chiclayo
              </p>
              <p class="email-muted" style="margin:0; font-size:11px; line-height:1.45; color:#7C6557;">
                &copy; ${currentYear} JUFRA Pomalca · Mensaje oficial enviado desde el Centro de Comunicación
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
        `;

        let enviado = false;
        let brevoErrorMsg = '';
        let gmailErrorMsg = '';

        // 1. Intentar con Brevo API si está configurada
        if (process.env.BREVO_API_KEY) {
            try {
                const response = await fetch('https://api.brevo.com/v3/smtp/email', {
                    method: 'POST',
                    headers: {
                        'accept': 'application/json',
                        'api-key': process.env.BREVO_API_KEY,
                        'content-type': 'application/json'
                    },
                    body: JSON.stringify({
                        sender: {
                            name: esNacional ? 'JUFRA Perú' : fratNombre,
                            email: emailUser
                        },
                        to: destinatarios,
                        subject: asunto,
                        htmlContent
                    })
                });

                if (response.ok) {
                    enviado = true;
                } else {
                    const errorData = await response.json().catch(() => ({}));
                    brevoErrorMsg = errorData.message || `HTTP ${response.status}`;
                    console.warn('Brevo API rechazó el envío, intentando fallback Gmail:', brevoErrorMsg);
                }
            } catch (brevoErr) {
                brevoErrorMsg = brevoErr.message;
                console.warn('Error de red con Brevo API, intentando fallback Gmail:', brevoErrorMsg);
            }
        }

        // 2. Fallback automático a Gmail Nodemailer (SSL 465) si Brevo falla o bloquea IP
        if (!enviado && emailPass && emailUser) {
            try {
                const nodemailer = require('nodemailer');
                const transporter = nodemailer.createTransport({
                    host: 'smtp.gmail.com',
                    port: 465,
                    secure: true,
                    auth: {
                        user: emailUser,
                        pass: emailPass
                    }
                });

                const senderLabel = esNacional ? 'JUFRA Perú' : fratNombre;
                const emails = destinatarios.map(d => d.email).filter(Boolean);
                if (emails.length === 1) {
                    await transporter.sendMail({
                        from: `"${senderLabel}" <${emailUser}>`,
                        to: emails[0],
                        subject: asunto,
                        html: htmlContent
                    });
                } else {
                    await transporter.sendMail({
                        from: `"${senderLabel}" <${emailUser}>`,
                        to: emailUser,
                        bcc: emails,
                        subject: asunto,
                        html: htmlContent
                    });
                }
                enviado = true;
            } catch (gmailErr) {
                gmailErrorMsg = gmailErr.message;
                console.error('Error en fallback Gmail Nodemailer:', gmailErrorMsg);
            }
        }

        if (!enviado) {
            return res.status(502).json({
                success: false,
                message: 'No se pudo enviar el correo en este momento.',
                error: brevoErrorMsg || gmailErrorMsg || 'Configuración de correo no disponible en el servidor.'
            });
        }

        // Registrar en historial
        try {
            await db('comunicaciones_historial').insert({
                canal: 'correo',
                filtro: filtro || 'todos',
                asunto: String(asunto).trim(),
                mensaje: String(mensaje).trim(),
                destinatarios_resumen: resumenAudiencia || (filtro === 'manual' ? correoManual : `${destinatarios.length} destinatario(s)`),
                destinatarios_count: destinatarios.length,
                fraternidad_id: targetFratId,
                es_nacional: esNacional,
                enviado_por: req.usuario.id || req.usuario._id
            });
        } catch (histErr) {
            console.warn('No se pudo guardar en historial de comunicación:', histErr.message);
        }

        return res.status(200).json({
            success: true,
            message: `Comunicado enviado exitosamente a ${destinatarios.length} destinatario(s).`
        });
    } catch (error) {
        console.error('Error en envío masivo:', error);
        res.status(500).json({
            success: false,
            message: 'Error al enviar el comunicado masivo',
            error: error.message
        });
    }
});

module.exports = router;
