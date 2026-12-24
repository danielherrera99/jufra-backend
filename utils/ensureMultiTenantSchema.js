const db = require('../db');

let schemaPromise = null;

async function ensureMultiTenantSchema() {
    if (schemaPromise) return schemaPromise;

    schemaPromise = (async () => {
        try {
            const pomalca = await db('fraternidades')
                .whereRaw('UPPER(nombre) LIKE ?', ['%POMALCA%'])
                .first();

            const pomalcaId = pomalca ? pomalca.id : null;

            const tablesWithFraternidad = [
                'peticiones',
                'espiritualidad',
                'cantos',
                'servicios',
                'formaciones',
                'documentos',
                'galeria',
                'mensajes',
                'solicitudes'
            ];

            for (const t of tablesWithFraternidad) {
                await db.raw(`
                    ALTER TABLE ${t}
                    ADD COLUMN IF NOT EXISTS fraternidad_id UUID REFERENCES fraternidades(id) ON DELETE SET NULL
                `);

                if (t === 'mensajes') {
                    await db.raw(`
                        UPDATE mensajes m
                        SET fraternidad_id = u.fraternidad_id
                        FROM usuarios u
                        WHERE m.remitente_id = u.id
                          AND m.fraternidad_id IS NULL
                          AND u.fraternidad_id IS NOT NULL
                    `);
                }

                if (pomalcaId) {
                    await db(t).whereNull('fraternidad_id').update({ fraternidad_id: pomalcaId });
                }
            }

            const tablesWithNacional = [
                'peticiones',
                'espiritualidad',
                'cantos',
                'servicios',
                'formaciones',
                'documentos',
                'galeria',
                'anuncios',
                'eventos',
                'finanzas',
                'inventario'
            ];

            for (const t of tablesWithNacional) {
                await db.raw(`
                    ALTER TABLE ${t}
                    ADD COLUMN IF NOT EXISTS es_nacional BOOLEAN NOT NULL DEFAULT false
                `);
            }

            // Columnas enriquecidas para el portal público de cada fraternidad
            const fratColumns = [
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS descripcion TEXT',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS lema VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS direccion VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS horario_reunion VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS instagram VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS facebook VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS tiktok VARCHAR(255)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS banner_url TEXT',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS logo_url TEXT',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS latitud NUMERIC(10, 6)',
                'ALTER TABLE fraternidades ADD COLUMN IF NOT EXISTS longitud NUMERIC(10, 6)'
            ];

            for (const colSql of fratColumns) {
                try {
                    await db.raw(colSql);
                } catch (colErr) {
                    // Columna ya existente o ignorar si ya fue aplicada
                }
            }

            // Tabla Maestra historial_hermanos y enlace persona_id en usuarios
            await db.raw(`
                CREATE TABLE IF NOT EXISTS historial_hermanos (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    dni VARCHAR(20) UNIQUE NOT NULL,
                    nombres VARCHAR(120) NOT NULL,
                    apellido_paterno VARCHAR(100) NOT NULL,
                    apellido_materno VARCHAR(100),
                    sexo VARCHAR(30),
                    fecha_nacimiento DATE,
                    email VARCHAR(150),
                    telefono VARCHAR(30),
                    direccion VARCHAR(255),
                    distrito VARCHAR(100),
                    parroquia VARCHAR(150),
                    ocupacion VARCHAR(150),
                    talla_polo VARCHAR(10),
                    alergias TEXT,
                    tipo_sangre VARCHAR(10),
                    condiciones_medicas TEXT,
                    nombre_contacto_emergencia VARCHAR(150),
                    contacto_emergencia VARCHAR(30),
                    parentesco_contacto_emergencia VARCHAR(60),
                    fraternidad_id UUID REFERENCES fraternidades(id) ON DELETE SET NULL,
                    anio_nifra VARCHAR(20),
                    anio_adofra VARCHAR(20),
                    fecha_ingreso DATE,
                    fecha_iniciacion DATE,
                    fecha_aceptacion DATE,
                    fecha_comprometido DATE,
                    fecha_renovacion DATE,
                    etapa_actual VARCHAR(50) NOT NULL DEFAULT 'aspirante',
                    sacramentos VARCHAR(255),
                    ministerios_talentos TEXT,
                    estado_actual VARCHAR(50) NOT NULL DEFAULT 'activo',
                    fraternidad_anterior VARCHAR(150),
                    fecha_egreso_motivo TEXT,
                    observaciones TEXT,
                    origen_registro VARCHAR(50) DEFAULT 'consejo',
                    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
                    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
                )
            `);

            await db.raw('CREATE INDEX IF NOT EXISTS idx_historial_hermanos_dni ON historial_hermanos (dni)');
            await db.raw('CREATE INDEX IF NOT EXISTS idx_historial_hermanos_fraternidad ON historial_hermanos (fraternidad_id)');

            try {
                await db.raw('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS persona_id UUID UNIQUE REFERENCES historial_hermanos(id) ON DELETE SET NULL');
                await db.raw('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS dni VARCHAR(20)');
                await db.raw("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS estado_acceso VARCHAR(30) DEFAULT 'pendiente'");
                await db.raw('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS reset_password_attempts INTEGER NOT NULL DEFAULT 0');
                await db.raw('CREATE INDEX IF NOT EXISTS idx_usuarios_persona_id ON usuarios (persona_id)');
                await db.raw("UPDATE usuarios SET estado_acceso = 'activo' WHERE activo = true AND (estado_acceso IS NULL OR estado_acceso = 'pendiente')");
            } catch (uColErr) {
                // Ignorar si ya existen
            }

            try {
                await db.raw("ALTER TABLE solicitudes ADD COLUMN IF NOT EXISTS mensaje TEXT DEFAULT ''");
            } catch (solErr) {
                // Ignorar si ya existe
            }

            await db.raw(`
                CREATE TABLE IF NOT EXISTS auditoria_accesos (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    usuario_id UUID REFERENCES usuarios(id) ON DELETE SET NULL,
                    actor_nombre VARCHAR(180) NOT NULL DEFAULT '',
                    actor_email VARCHAR(180) DEFAULT '',
                    accion VARCHAR(80) NOT NULL,
                    area VARCHAR(60) NOT NULL DEFAULT 'accesos',
                    modulo VARCHAR(100) NOT NULL DEFAULT 'Accesos',
                    descripcion TEXT NOT NULL,
                    detalles JSONB,
                    fraternidad_id UUID REFERENCES fraternidades(id) ON DELETE SET NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `);
            await db.raw('CREATE INDEX IF NOT EXISTS idx_auditoria_accesos_frat_created ON auditoria_accesos (fraternidad_id, created_at DESC)');
            await db.raw('CREATE INDEX IF NOT EXISTS idx_auditoria_accesos_area ON auditoria_accesos (area)');

            try {
                await db.raw('ALTER TABLE asistencias ADD COLUMN IF NOT EXISTS persona_id UUID REFERENCES historial_hermanos(id) ON DELETE SET NULL');
                await db.raw('CREATE INDEX IF NOT EXISTS idx_asistencias_persona_id ON asistencias (persona_id)');
                await db.raw(`
                    UPDATE asistencias a
                    SET persona_id = u.persona_id
                    FROM usuarios u
                    WHERE a.usuario_id = u.id
                      AND a.persona_id IS NULL
                      AND u.persona_id IS NOT NULL
                `);
            } catch (asErr) {
                // Ignorar si ya existe
            }

            const formacionCols = [
                "ALTER TABLE formaciones ADD COLUMN IF NOT EXISTS categoria VARCHAR(60) DEFAULT 'carisma'",
                'ALTER TABLE formaciones ADD COLUMN IF NOT EXISTS autor_nombre VARCHAR(150)',
                'ALTER TABLE formaciones ADD COLUMN IF NOT EXISTS lecturas INTEGER NOT NULL DEFAULT 0'
            ];
            for (const fSql of formacionCols) {
                try {
                    await db.raw(fSql);
                } catch (fErr) {
                    // Ignorar si ya existe
                }
            }

            const actasCols = [
                'ALTER TABLE actas ADD COLUMN IF NOT EXISTS es_nacional BOOLEAN NOT NULL DEFAULT false',
                'ALTER TABLE actas ADD COLUMN IF NOT EXISTS lecturas INTEGER NOT NULL DEFAULT 0'
            ];
            for (const aSql of actasCols) {
                try {
                    await db.raw(aSql);
                } catch (aErr) {
                    // Ignorar si ya existe
                }
            }

            try {
                await db.raw('ALTER TABLE documentos ADD COLUMN IF NOT EXISTS lecturas INTEGER NOT NULL DEFAULT 0');
            } catch (dErr) {
                // Ignorar si ya existe
            }

            try {
                await db.raw('ALTER TABLE galeria ADD COLUMN IF NOT EXISTS vistas INTEGER NOT NULL DEFAULT 0');
            } catch (gErr) {
                // Ignorar si ya existe
            }

            await db.raw(`
                CREATE TABLE IF NOT EXISTS comunicaciones_historial (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    canal VARCHAR(30) NOT NULL DEFAULT 'correo',
                    filtro VARCHAR(50) DEFAULT 'todos',
                    asunto VARCHAR(255) NOT NULL,
                    mensaje TEXT NOT NULL,
                    destinatarios_resumen VARCHAR(255) DEFAULT '',
                    destinatarios_count INTEGER NOT NULL DEFAULT 0,
                    fraternidad_id UUID REFERENCES fraternidades(id) ON DELETE SET NULL,
                    es_nacional BOOLEAN NOT NULL DEFAULT false,
                    enviado_por UUID REFERENCES usuarios(id) ON DELETE SET NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `);

            try {
                await db.raw("ALTER TABLE web_config ADD COLUMN IF NOT EXISTS hero_estilo VARCHAR(30) NOT NULL DEFAULT 'carrusel'");
            } catch (wcErr) {
                // Ignorar si ya existe
            }

            await db.raw(`
                CREATE TABLE IF NOT EXISTS hero_slides (
                    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    orden INTEGER NOT NULL DEFAULT 0,
                    activo BOOLEAN NOT NULL DEFAULT true,
                    brand_kicker VARCHAR(160) DEFAULT '',
                    title VARCHAR(255) NOT NULL,
                    status_highlight VARCHAR(255) DEFAULT '',
                    description TEXT DEFAULT '',
                    primary_label VARCHAR(120) DEFAULT 'Únete a la fraternidad',
                    primary_action VARCHAR(255) DEFAULT 'modal-unete',
                    secondary_note VARCHAR(255) DEFAULT 'Parroquia María del Perpetuo Socorro · Pomalca',
                    footer_note VARCHAR(255) DEFAULT 'Domingos 5:00 PM · Pomalca',
                    info_target VARCHAR(255) DEFAULT '#mision',
                    modal_categoria VARCHAR(120) DEFAULT 'Encuentros',
                    modal_subtitulo VARCHAR(120) DEFAULT 'Entrada libre',
                    modal_titulo VARCHAR(255) DEFAULT '',
                    modal_descripcion TEXT DEFAULT '',
                    modal_fecha VARCHAR(120) DEFAULT 'Todos los domingos',
                    modal_horario VARCHAR(120) DEFAULT '17:00 - 19:00',
                    modal_lugar VARCHAR(180) DEFAULT 'Salones de la Parroquia de Pomalca',
                    modal_responsable VARCHAR(180) DEFAULT 'Consejo Local · JUFRA Pomalca',
                    modal_cta_label VARCHAR(100) DEFAULT 'Confirmar asistencia',
                    image_url TEXT NOT NULL,
                    image_alt VARCHAR(255) DEFAULT 'Imagen destacada JUFRA',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `);

            const existingHero = await db('hero_slides').count('id as count').first();
            if (parseInt(existingHero?.count || 0, 10) === 0) {
                await db('hero_slides').insert([
                    {
                        orden: 1,
                        activo: true,
                        brand_kicker: 'JUFRA POMALCA · ENCUENTRO FRATERNO',
                        title: 'Juventud Franciscana en Camino',
                        status_highlight: 'Encuentro Semanal Fraterno · Domingos 5:00 PM',
                        description: 'Siguiendo los pasos de San Francisco de Asís y Santa Clara, viviendo el Evangelio en fraternidad, alegría y servicio desde nuestra comunidad.',
                        primary_label: 'Únete a la fraternidad',
                        primary_action: 'modal-unete',
                        secondary_note: 'Salones de la Parroquia de Pomalca',
                        footer_note: 'Domingos 5:00 PM · Pomalca',
                        info_target: '#mision',
                        modal_categoria: 'Encuentros',
                        modal_subtitulo: '30 cupos abiertos',
                        modal_titulo: 'Encuentro Semanal Fraterno',
                        modal_descripcion: 'Nos reunimos semana a semana porque sentimos el llamado profundo de Dios a vivir el Santo Evangelio a ejemplo de San Francisco de Asís, convirtiéndonos en instrumentos de paz y bien.',
                        modal_fecha: 'Todos los domingos',
                        modal_horario: '17:00 - 19:00',
                        modal_lugar: 'Salones de la Parroquia de Pomalca',
                        modal_responsable: 'Consejo Local · JUFRA Pomalca',
                        modal_cta_label: 'Confirmar asistencia',
                        image_url: '/hero_jufra_background.png',
                        image_alt: 'Encuentro juvenil franciscano en Pomalca'
                    },
                    {
                        orden: 2,
                        activo: true,
                        brand_kicker: 'CARISMA Y SERVICIO · LAUDATO SI',
                        title: 'Fe, Formación y Compromiso Solidario',
                        status_highlight: 'Etapas formativas vivas y apostolados locales',
                        description: 'Caminamos en comunidad a través de nuestras etapas de Iniciado, Aceptado y Comprometido, sirviendo con sencillez a quienes más lo necesitan.',
                        primary_label: 'Ver actividades',
                        primary_action: '#eventos',
                        secondary_note: 'Formación continua y misiones parroquiales',
                        footer_note: 'Domingos 5:00 PM · Pomalca',
                        info_target: '#historia',
                        modal_categoria: 'Formación y Servicio',
                        modal_subtitulo: '3 etapas vivas',
                        modal_titulo: 'Camino Formativo Franciscano',
                        modal_descripcion: 'Acompañamos tu proceso personal de fe y discernimiento vocacional mediante talleres, oración comunitaria y jornadas solidarias.',
                        modal_fecha: 'Calendario mensual',
                        modal_horario: 'Jornadas y retiros',
                        modal_lugar: 'Parroquia María del Perpetuo Socorro',
                        modal_responsable: 'Secretaría de Formación · Pomalca',
                        modal_cta_label: 'Quiero participar',
                        image_url: '/hero_ofs_san_damian.png',
                        image_alt: 'Cristo de San Damián y espiritualidad franciscana'
                    },
                    {
                        orden: 3,
                        activo: true,
                        brand_kicker: 'RED NACIONAL · JUFRA PERÚ',
                        title: 'Caminamos Unidos en Todo el Perú',
                        status_highlight: 'Comunión fraterna · Región Norte y Diócesis de Chiclayo',
                        description: 'Conoce las fraternidades locales de la Juventud Franciscana que comparten el mismo carisma evangélico en las distintas regiones del país.',
                        primary_label: 'Explorar JUFRA Perú',
                        primary_action: '#nacional',
                        secondary_note: 'Directorio nacional de fraternidades',
                        footer_note: 'Domingos 5:00 PM · Pomalca',
                        info_target: '#nacional',
                        modal_categoria: 'Comunión Nacional',
                        modal_subtitulo: 'Red JUFRA Perú',
                        modal_titulo: 'Fraternidades Unidas en el Perú',
                        modal_descripcion: 'Articulados junto a la Orden Franciscana Seglar (OFS) y fraternidades hermanas de todo el país en misión, formación y fraternidad.',
                        modal_fecha: 'Todo el año',
                        modal_horario: 'Encuentros regionales y nacionales',
                        modal_lugar: 'Región Norte · Diócesis de Chiclayo',
                        modal_responsable: 'Consejo Nacional JUFRA Perú',
                        modal_cta_label: 'Unirme ahora',
                        image_url: '/hero_ofs_background.png',
                        image_alt: 'Comunión nacional de la Juventud Franciscana del Perú'
                    }
                ]);
            }
        } catch (err) {
            console.error('⚠️ Error en ensureMultiTenantSchema:', err.message);
            schemaPromise = null;
        }
    })();

    return schemaPromise;
}

module.exports = ensureMultiTenantSchema;
