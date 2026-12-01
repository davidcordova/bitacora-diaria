import sqlite3
import os
import json
import logging
import secrets
from contextlib import contextmanager
from datetime import datetime, timedelta
from werkzeug.security import generate_password_hash, check_password_hash
from crypto_utils import encrypt_vault_secret

logger = logging.getLogger('bitacora.db')

# Contraseñas por defecto conocidas/filtradas: las cuentas que aún las usen deben cambiarla al ingresar
WEAK_DEFAULT_PASSWORDS = ('M1un1c4cl4v3', '123456', '12345678', 'admin', 'password')
MIN_PASSWORD_LENGTH = 8

try:
    from zoneinfo import ZoneInfo
    PERU_TZ = ZoneInfo("America/Lima")
except Exception:
    PERU_TZ = None

def get_peru_now():
    if PERU_TZ:
        return datetime.now(PERU_TZ)
    from datetime import timezone
    return datetime.now(timezone(timedelta(hours=-5)))

def get_peru_now_str():
    return get_peru_now().strftime('%Y-%m-%d %H:%M:%S')

def get_peru_today_str():
    return get_peru_now().strftime('%Y-%m-%d')

def is_production_mode():
    return bool(
        os.environ.get('COOLIFY_CONTAINER_NAME') or
        os.environ.get('COOLIFY_URL') or
        os.environ.get('COOLIFY_RESOURCE_UUID') or
        os.environ.get('FLASK_ENV') == 'production' or
        os.environ.get('ENV') == 'production' or
        os.environ.get('APP_ENV') == 'production'
    )

DB_PATH = os.environ.get('DATABASE_PATH') or os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'bitacora.db'
)

try:
    from flask import g, has_app_context
except ImportError:
    has_app_context = None

def _new_connection():
    conn = sqlite3.connect(DB_PATH, timeout=45.0)
    conn.row_factory = sqlite3.Row
    conn.create_function("peru_now", 0, get_peru_now_str)
    conn.create_function("peru_today", 0, get_peru_today_str)
    conn.execute("PRAGMA busy_timeout = 45000")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA cache_size = -16000")
    conn.execute("PRAGMA temp_store = MEMORY")
    return conn


@contextmanager
def db_write_transaction():
    """
    Contexto transaccional con `BEGIN IMMEDIATE` para evitar deadlocks `SQLITE_BUSY`
    al escalar de lectura a escritura entre múltiples workers Gunicorn en modo WAL.
    """
    conn = sqlite3.connect(DB_PATH, timeout=45.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.create_function("peru_now", 0, get_peru_now_str)
    conn.create_function("peru_today", 0, get_peru_today_str)
    conn.execute("PRAGMA busy_timeout = 45000")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA cache_size = -16000")
    conn.execute("PRAGMA temp_store = MEMORY")
    try:
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.execute("COMMIT")
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        conn.close()


def _is_open(conn):
    try:
        conn.total_changes  # lanza ProgrammingError si la conexión fue cerrada
        return True
    except sqlite3.ProgrammingError:
        return False


def get_db():
    if has_app_context and has_app_context():
        # Reutilizar la conexión de la petición, salvo que un endpoint/helper ya la haya cerrado
        cached = g.get('_db_conn')
        if cached is not None and _is_open(cached):
            return cached
        conn = _new_connection()
        g._db_conn = conn
        if '_open_conns' not in g:
            g._open_conns = []
        g._open_conns.append(conn)
        return conn

    return _new_connection()

def init_db():
    # Asegurar modo WAL en el archivo de base de datos una sola vez
    try:
        w_conn = sqlite3.connect(DB_PATH, timeout=45.0)
        w_conn.execute("PRAGMA journal_mode = WAL")
        w_conn.execute("PRAGMA synchronous = NORMAL")
        w_conn.close()
    except Exception as e:
        logger.warning("[DB Init] Advertencia configurando WAL: %s", e)

    conn = get_db()
    cursor = conn.cursor()

    
    # 0. Crear tabla users si no existe
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            email TEXT,
            password_hash TEXT NOT NULL,
            full_name TEXT NOT NULL,
            role TEXT DEFAULT 'analista',
            phone TEXT,
            is_active INTEGER DEFAULT 1,
            team_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')

    # 1. Crear tabla teams si no existe
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS teams (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL,
            descripcion TEXT,
            lider_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (lider_id) REFERENCES users(id)
        )
    ''')

    # 2. Verificar/Crear columnas team_id y phone en users
    cursor.execute("PRAGMA table_info(users)")
    user_columns = [col[1] for col in cursor.fetchall()]
    if 'team_id' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN team_id INTEGER REFERENCES teams(id)")
    if 'phone' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN phone TEXT")
    if 'security_pin_hash' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN security_pin_hash TEXT")
    if 'must_change_password' not in user_columns:
        cursor.execute("ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0")

    # 3. Crear tabla de bitácoras si no existe
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS bitacoras (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            fecha TEXT NOT NULL,
            hora_inicio TEXT,
            colaborador TEXT NOT NULL,
            area TEXT NOT NULL,
            pendientes TEXT,
            necesita_apoyo TEXT DEFAULT 'No',
            apoyo_detalle TEXT,
            prioridad_siguiente TEXT,
            tiempo_total_min INTEGER DEFAULT 0,
            resumen_texto TEXT,
            estado TEXT DEFAULT 'generada',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id)
        )
    ''')

    # 4. Crear tabla de actividades vinculada a la bitácora
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS actividades (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bitacora_id INTEGER,
            orden INTEGER DEFAULT 0,
            hora_inicio TEXT,
            hora_fin TEXT,
            duracion_min INTEGER DEFAULT 0,
            tipo_trabajo TEXT,
            descripcion TEXT NOT NULL,
            para_cliente TEXT,
            estado TEXT DEFAULT 'en_proceso',
            parent_task_id INTEGER,
            shared_with TEXT DEFAULT '[]',
            shared_uuid TEXT,
            shared_origin_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (bitacora_id) REFERENCES bitacoras(id) ON DELETE CASCADE,
            FOREIGN KEY (parent_task_id) REFERENCES actividades(id)
        )
    ''')

    # Verificar columnas parent_task_id, updated_at, evidencias y shared en actividades si ya existía la tabla
    cursor.execute("PRAGMA table_info(actividades)")
    act_columns = [col[1] for col in cursor.fetchall()]
    if 'parent_task_id' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN parent_task_id INTEGER REFERENCES actividades(id)")
    if 'updated_at' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN updated_at DATETIME")
        cursor.execute("UPDATE actividades SET updated_at = created_at WHERE updated_at IS NULL")
    if 'evidencias' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN evidencias TEXT DEFAULT '[]'")
    if 'shared_with' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN shared_with TEXT DEFAULT '[]'")
    if 'shared_uuid' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN shared_uuid TEXT")
    if 'shared_origin_id' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN shared_origin_id INTEGER")
    if 'deleted_at' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN deleted_at DATETIME")
    if 'is_deleted' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN is_deleted INTEGER DEFAULT 0")
    if 'comentarios' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN comentarios TEXT")
    if 'tipo_vinculo' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN tipo_vinculo TEXT DEFAULT 'continuacion'")
    if 'created_by_user_id' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN created_by_user_id INTEGER REFERENCES users(id)")
    if 'updated_by_user_id' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN updated_by_user_id INTEGER REFERENCES users(id)")
    if 'hora_fin' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN hora_fin TEXT")
    if 'last_stagnant_notified_at' not in act_columns:
        cursor.execute("ALTER TABLE actividades ADD COLUMN last_stagnant_notified_at DATETIME")
    if 'client_uid' not in act_columns:
        # Identificador temporal generado por el navegador (act-...): evita duplicados cuando
        # una actividad nueva se edita mientras su primer guardado aún está en vuelo
        cursor.execute("ALTER TABLE actividades ADD COLUMN client_uid TEXT")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_client_uid ON actividades(bitacora_id, client_uid)")

    # Flujo de aprobación del líder: última decisión tomada sobre una tarea "En revisión"
    # revision_decision: 'aprobada_continuar' | 'aprobada_cerrada' | 'devuelta'
    for col, ddl in (
        ('revision_decision', 'TEXT'),
        ('revision_comentario', 'TEXT'),
        ('revisado_por', 'INTEGER REFERENCES users(id)'),
        ('revisado_at', 'DATETIME'),
    ):
        if col not in act_columns:
            cursor.execute(f"ALTER TABLE actividades ADD COLUMN {col} {ddl}")

    # Una sola bitácora por colaborador y fecha (evita duplicados por carreras entre workers)
    try:
        cursor.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_bitacoras_user_fecha ON bitacoras(user_id, fecha) WHERE user_id IS NOT NULL")
    except sqlite3.IntegrityError as e:
        logger.warning("[DB] No se pudo crear el índice único de bitácoras (existen duplicados a revisar): %s", e)

    # Registro de intentos fallidos de inicio de sesión (anti fuerza bruta)
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS login_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT,
            ip TEXT,
            created_at INTEGER NOT NULL
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_login_attempts_user ON login_attempts(username, created_at)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip, created_at)")

    # 4.1. Crear índices de rendimiento para consultas concurrentes, búsqueda y rollover
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_bitacoras_fecha ON bitacoras(fecha)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_bitacoras_user ON bitacoras(user_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_bitacoras_fecha_userid ON bitacoras(fecha, user_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_bitacora ON actividades(bitacora_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_bitacora_deleted_estado ON actividades(bitacora_id, is_deleted, estado)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_parent ON actividades(parent_task_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_shared ON actividades(shared_uuid)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_estado ON actividades(estado)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_deleted ON actividades(is_deleted, deleted_at)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_stagnant ON actividades(estado, updated_at, last_stagnant_notified_at)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_creator ON actividades(created_by_user_id)")

    # 4.1.1 Limpieza retroactiva de evidencias duplicadas (movida al bloque _run_once más abajo)

    # 4.2. Crear tabla buzon_sugerencias y buzon_votos
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS buzon_sugerencias (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            colaborador TEXT,
            es_anonimo INTEGER DEFAULT 0,
            categoria TEXT DEFAULT 'sistema',
            titulo TEXT NOT NULL,
            descripcion TEXT NOT NULL,
            impacto TEXT DEFAULT 'medio',
            estado TEXT DEFAULT 'pendiente',
            respuesta_admin TEXT,
            respondido_por TEXT,
            respondido_at DATETIME,
            votos INTEGER DEFAULT 0,
            evidencias TEXT DEFAULT '[]',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        )
    ''')
    try:
        cursor.execute("ALTER TABLE buzon_sugerencias ADD COLUMN evidencias TEXT DEFAULT '[]'")
    except sqlite3.OperationalError:
        pass
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_buzon_estado ON buzon_sugerencias(estado)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_buzon_user ON buzon_sugerencias(user_id)")

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS buzon_votos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sugerencia_id INTEGER,
            user_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(sugerencia_id, user_id),
            FOREIGN KEY (sugerencia_id) REFERENCES buzon_sugerencias(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')

    # 4.3. Crear tabla user_delegations para apoyo entre colaboradores
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS user_delegations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            delegate_user_id INTEGER NOT NULL,
            target_user_id INTEGER NOT NULL,
            team_id INTEGER,
            tipo_alcance TEXT DEFAULT 'colaborador' CHECK(tipo_alcance IN ('colaborador', 'equipo', 'global')),
            motivo TEXT,
            is_active INTEGER DEFAULT 1,
            assigned_by INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (delegate_user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL,
            FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE RESTRICT
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_delegations_delegate ON user_delegations(delegate_user_id, is_active)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_delegations_target ON user_delegations(target_user_id, is_active)")

    # 5. Garantizar que exista la cuenta admin. Solo se fija contraseña al CREARLA:
    #    nunca se sobrescribe la contraseña de un admin existente (antes se reseteaba en cada arranque).
    cursor.execute("SELECT id FROM users WHERE username = 'admin'")
    admin_row = cursor.fetchone()
    if admin_row:
        cursor.execute('''
            UPDATE users SET role = 'admin', is_active = 1, phone = COALESCE(phone, '51999888777')
            WHERE username = 'admin'
        ''')
    else:
        # Sin contraseña inicial por variable de entorno se genera una aleatoria (se muestra una sola vez
        # en el log del contenedor) y se obliga a cambiarla en el primer ingreso.
        initial_admin_password = os.environ.get('ADMIN_INITIAL_PASSWORD')
        must_change = 0
        if not initial_admin_password:
            initial_admin_password = secrets.token_urlsafe(12)
            must_change = 1
            logger.warning("[DB] Cuenta 'admin' creada con contraseña temporal: %s (cámbiala al ingresar)", initial_admin_password)
        cursor.execute('''
            INSERT INTO users (username, email, password_hash, full_name, role, phone, is_active, must_change_password, created_at)
            VALUES ('admin', 'admin@marketingalterno.pe', ?, 'Administrador Principal', 'admin', '51999888777', 1, ?, CURRENT_TIMESTAMP)
        ''', (generate_password_hash(initial_admin_password), must_change))

    # 5.1 Auto-sincronizar consistencia de líderes y equipos
    cursor.execute('''
        UPDATE users SET team_id = (SELECT t.id FROM teams t WHERE t.lider_id = users.id LIMIT 1),
                         role = CASE WHEN role = 'admin' THEN 'admin' ELSE 'lider' END
        WHERE id IN (SELECT lider_id FROM teams WHERE lider_id IS NOT NULL)
          AND (team_id IS NULL OR role NOT IN ('lider', 'admin'))
    ''')

    # 6. Crear tabla system_settings para configuraciones globales y branding
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS system_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    default_settings = [
        ('hora_inicio_default', '08:30'),
        ('system_title', 'Bitácora Diaria | Marketing Alterno Perú'),
        ('logo_url', ''),
        ('favicon_url', ''),
        ('login_bg_url', 'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=1600&q=80'),
        ('login_bg_type', 'image'),
        ('login_heading', 'Bitacora Digital'),
        ('login_subheading', 'Marketing Alterno Perú'),
        ('system_mode', 'production'),
        ('show_demo_logins', 'false')
    ]
    for key, val in default_settings:
        cursor.execute("INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)", (key, val))

    # 6.1 Crear tabla notifications para sincronización de alertas del sistema
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            type TEXT DEFAULT 'info',
            is_read INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read)")

    # 6.2 Crear tabla quick_links (Accesos Directos y Marcadores Rápidos)
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS quick_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            titulo TEXT NOT NULL,
            url TEXT NOT NULL,
            categoria TEXT DEFAULT 'General',
            descripcion TEXT,
            icono TEXT DEFAULT 'Link',
            color TEXT DEFAULT '#00F0FF',
            usuario TEXT,
            password TEXT,
            visibilidad TEXT CHECK(visibilidad IN ('personal', 'compartida', 'equipo', 'global')) DEFAULT 'personal',
            shared_with TEXT DEFAULT '[]',
            team_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_quicklinks_user ON quick_links(user_id, visibilidad)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_quicklinks_team ON quick_links(team_id)")

    # 6.3 Bóveda IT: Empresas y Marcas
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_empresas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL UNIQUE,
            color TEXT DEFAULT '#3B82F6',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_marcas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            empresa_id INTEGER NOT NULL,
            nombre TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (empresa_id) REFERENCES it_empresas(id) ON DELETE CASCADE,
            UNIQUE(empresa_id, nombre)
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_it_marcas_empresa ON it_marcas(empresa_id)")

    # 6.4 Bóveda IT: Credenciales Corporativas
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_credentials (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            empresa_id INTEGER NOT NULL,
            marca_id INTEGER,
            plataforma TEXT NOT NULL,
            tipo_servicio TEXT NOT NULL DEFAULT 'General',
            url_acceso TEXT,
            usuario_login TEXT NOT NULL,
            password_secret TEXT NOT NULL,
            notas TEXT,
            tipo_cuenta TEXT DEFAULT 'operativa',
            is_active INTEGER DEFAULT 1,
            created_by INTEGER NOT NULL,
            updated_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (empresa_id) REFERENCES it_empresas(id) ON DELETE RESTRICT,
            FOREIGN KEY (marca_id) REFERENCES it_marcas(id) ON DELETE SET NULL,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
            FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_it_credentials_empresa ON it_credentials(empresa_id, marca_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_it_credentials_plataforma ON it_credentials(plataforma)")

    # 6.5 Bóveda IT: Permisos Granulares por Usuario
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_credential_permissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            credential_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            can_view INTEGER NOT NULL DEFAULT 1,
            can_edit INTEGER NOT NULL DEFAULT 0,
            assigned_by INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (credential_id) REFERENCES it_credentials(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE RESTRICT,
            UNIQUE(credential_id, user_id)
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_it_perm_user ON it_credential_permissions(user_id, credential_id)")

    # 6.6 Bóveda IT: Log de Auditoría
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_credential_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            credential_id INTEGER,
            user_id INTEGER NOT NULL,
            action TEXT NOT NULL,
            ip_or_agent TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (credential_id) REFERENCES it_credentials(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_it_audit_cred ON it_credential_audit(credential_id, created_at)")

    # 6.7 Datos Iniciales para Empresas y Marcas IT
    cursor.execute("SELECT COUNT(*) FROM it_empresas")
    if cursor.fetchone()[0] == 0:
        cursor.execute("INSERT INTO it_empresas (nombre, color) VALUES ('Marketing Alterno Perú', '#00F0FF')")
        emp1_id = cursor.lastrowid
        cursor.execute("INSERT INTO it_empresas (nombre, color) VALUES ('Inversiones & Retail Group', '#A855F7')")
        emp2_id = cursor.lastrowid

        # Marcas
        cursor.execute("INSERT INTO it_marcas (empresa_id, nombre) VALUES (?, 'Sede Central')", (emp1_id,))
        m1_id = cursor.lastrowid
        cursor.execute("INSERT INTO it_marcas (empresa_id, nombre) VALUES (?, 'Alterno Digital')", (emp1_id,))
        m2_id = cursor.lastrowid
        cursor.execute("INSERT INTO it_marcas (empresa_id, nombre) VALUES (?, 'Retail Direct')", (emp2_id,))
        m3_id = cursor.lastrowid

        # Admin user id
        cursor.execute("SELECT id FROM users WHERE username = 'admin'")
        admin_u = cursor.fetchone()
        admin_uid = admin_u[0] if admin_u else 1

        # En entorno LOCAL únicamente: insertar credenciales de ejemplo y accesos directos de prueba
        if not is_production_mode():
            initial_creds = [
                (emp1_id, m1_id, 'Zimbra Mail', 'Correo Corporativo', 'https://mail.marketingalterno.pe', 'admin@marketingalterno.pe', 'Z1mbr4#Mkt2026!', 'Panel de administración Zimbra 9 Network Edition', 'admin', admin_uid),
                (emp1_id, m2_id, 'Odoo ERP', 'ERP / Finanzas', 'https://odoo.marketingalterno.pe', 'soporte.sistemas', '0d00_P3ru#4829', 'Base de datos principal de producción v16', 'operativa', admin_uid),
                (emp1_id, m1_id, 'Synology NAS IT', 'Storage / Servidor', 'https://nas.marketingalterno.pe:5001', 'root_nas', 'N@s_B4ckup#992', 'Almacenamiento de backups y repositorios de diseño', 'master', admin_uid),
                (emp1_id, m1_id, 'Office 365 Admin', 'Cloud / Correo', 'https://admin.microsoft.com', 'itadmin@marketingalterno.pe', 'M365#AdminSec_26', 'Portal Tenant M365 Business Standard', 'admin', admin_uid),
                (emp2_id, m3_id, 'Zoom Enterprise', 'Comunicaciones', 'https://zoom.us/signin', 'comunicaciones@retailgroup.pe', 'Z00m#Corp_4411', 'Licencia Business para reuniones corporativas', 'operativa', admin_uid),
            ]
            for c in initial_creds:
                cursor.execute('''
                    INSERT INTO it_credentials 
                    (empresa_id, marca_id, plataforma, tipo_servicio, url_acceso, usuario_login, password_secret, notas, tipo_cuenta, created_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''', c)
                new_cred_id = cursor.lastrowid
                # Permiso automático completo para el admin
                cursor.execute('''
                    INSERT INTO it_credential_permissions (credential_id, user_id, can_view, can_edit, assigned_by)
                    VALUES (?, ?, 1, 1, ?)
                ''', (new_cred_id, admin_uid, admin_uid))

            # Accesos directos de ejemplo (solo local)
            cursor.execute("SELECT COUNT(*) FROM quick_links")
            if cursor.fetchone()[0] == 0:
                cursor.execute('''
                    INSERT INTO quick_links (user_id, titulo, url, categoria, descripcion, icono, color, visibilidad)
                    VALUES (?, 'Google Workspace', 'https://workspace.google.com', 'Herramientas', 'Suite de productividad y correo corporativo', 'Mail', '#00F0FF', 'global')
                ''', (admin_uid,))
                cursor.execute('''
                    INSERT INTO quick_links (user_id, titulo, url, categoria, descripcion, icono, color, visibilidad)
                    VALUES (?, 'Portal Zimbra Webmail', 'https://mail.marketingalterno.pe', 'Comunicaciones', 'Acceso directo al correo corporativo Zimbra', 'Mail', '#3B82F6', 'global')
                ''', (admin_uid,))
                cursor.execute('''
                    INSERT INTO quick_links (user_id, titulo, url, categoria, descripcion, icono, color, visibilidad)
                    VALUES (?, 'Panel de Servidores AWS', 'https://aws.amazon.com/console', 'Sistemas', 'Consola de nube AWS para gestión de instancias', 'Server', '#F59E0B', 'equipo')
                ''', (admin_uid,))

    def _run_once(flag_key):
        """True solo la primera vez para una tarea de mantenimiento; registra el flag de forma atómica."""
        cursor.execute("INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)", (flag_key, get_peru_now_str()))
        return cursor.rowcount == 1

    # 6.8 Bóveda IT: Directorio de Cuentas de Usuarios por Plataforma (Soporte y Reseteo)
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_platform_users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            empresa_id INTEGER NOT NULL,
            marca_id INTEGER,
            plataforma TEXT NOT NULL,
            colaborador_nombre TEXT NOT NULL,
            colaborador_cargo TEXT,
            colaborador_email TEXT,
            colaborador_telefono TEXT,
            usuario_login TEXT NOT NULL,
            password_actual TEXT NOT NULL,
            password_anterior TEXT,
            estado TEXT CHECK(estado IN ('activo', 'suspendido', 'por_crear', 'baja')) DEFAULT 'activo',
            ultimo_reseteo DATETIME DEFAULT CURRENT_TIMESTAMP,
            notas TEXT,
            created_by INTEGER NOT NULL,
            updated_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (empresa_id) REFERENCES it_empresas(id) ON DELETE RESTRICT,
            FOREIGN KEY (marca_id) REFERENCES it_marcas(id) ON DELETE SET NULL,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
            FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_platform_users_emp_plat ON it_platform_users(empresa_id, plataforma)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_platform_users_colab ON it_platform_users(colaborador_nombre)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_platform_users_login ON it_platform_users(usuario_login)")

    # 6.9 Bóveda IT: Auditoría de Consultas, Ediciones y Reseteos en Directorio de Cuentas
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_platform_user_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            platform_user_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            action TEXT NOT NULL,
            ip_or_agent TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (platform_user_id) REFERENCES it_platform_users(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_platform_user_audit_pu ON it_platform_user_audit(platform_user_id, created_at DESC)")

    # PRODUCCIÓN: limpieza Única de datos semilla de prueba. Antes se ejecutaba en CADA arranque
    # (borrando cualquier credencial/enlace real que coincidiera con esos nombres) y, en una base
    # nueva, fallaba porque it_platform_users aún no existía.
    if is_production_mode() and _run_once('seed_cleanup_v1_done'):
        sample_cred_logins = [
            'admin@marketingalterno.pe', 'soporte.sistemas', 'root_nas',
            'itadmin@marketingalterno.pe', 'comunicaciones@retailgroup.pe'
        ]
        q_marks = ','.join(['?'] * len(sample_cred_logins))
        cursor.execute(f"DELETE FROM it_credential_permissions WHERE credential_id IN (SELECT id FROM it_credentials WHERE usuario_login IN ({q_marks}))", sample_cred_logins)
        cursor.execute(f"DELETE FROM it_credentials WHERE usuario_login IN ({q_marks})", sample_cred_logins)

        sample_links = ['Google Workspace', 'Portal Zimbra Webmail', 'Panel de Servidores AWS']
        l_marks = ','.join(['?'] * len(sample_links))
        cursor.execute(f"DELETE FROM quick_links WHERE titulo IN ({l_marks})", sample_links)

        sample_colabs = [
            'Carlos Mendoza Vargas', 'Lucía Torres Paredes', 'Diego Rivas Chávez',
            'Mariana Quispe Benítez', 'Jorge Herrera Silva', 'Ana Sofía Morales',
            'Rodrigo Gómez Flores', 'Álvaro Castillo Wong', 'Valeria Paz Soldán',
            'Fernando Cáceres Luna', 'Patricia Ramos Vega', 'Nuevo Colaborador TI'
        ]
        c_marks = ','.join(['?'] * len(sample_colabs))
        cursor.execute(f"DELETE FROM it_platform_users WHERE colaborador_nombre IN ({c_marks})", sample_colabs)

    # 6.9 Datos Semilla para Cuentas de Usuarios por Plataforma (SOLO en entorno local)
    cursor.execute("SELECT COUNT(*) FROM it_platform_users")
    if not is_production_mode() and cursor.fetchone()[0] == 0:
        cursor.execute("SELECT id FROM it_empresas ORDER BY id ASC LIMIT 2")
        emp_rows = cursor.fetchall()
        e1_id = emp_rows[0][0] if len(emp_rows) > 0 else 1
        e2_id = emp_rows[1][0] if len(emp_rows) > 1 else e1_id

        cursor.execute("SELECT id FROM users WHERE username = 'admin'")
        admin_u = cursor.fetchone()
        admin_uid = admin_u[0] if admin_u else 1

        sample_platform_users = [
            (e1_id, None, 'Zimbra Mail', 'Carlos Mendoza Vargas', 'Jefe de Marketing Digital', 'carlos.mendoza@marketingalterno.pe', '51987654321', 'carlos.mendoza', 'Z1mb#Car_2026', 'activo', 'Cuenta principal de correo corporativo'),
            (e1_id, None, 'Zimbra Mail', 'Lucía Torres Paredes', 'Diseñadora Gráfica Sr.', 'lucia.torres@marketingalterno.pe', '51981234567', 'lucia.torres', 'LuT0rr3s#9941', 'activo', 'Acceso webmail y Thunderbird'),
            (e1_id, None, 'Zimbra Mail', 'Diego Rivas Chávez', 'Analista de Contenidos', 'diego.rivas@marketingalterno.pe', '51976543210', 'diego.rivas', 'R1v4s#Zmb_882', 'activo', 'Cliente suele pedir cambio de clave por olvido'),
            (e1_id, None, 'Odoo ERP', 'Mariana Quispe Benítez', 'Contadora General', 'mariana.quispe@marketingalterno.pe', '51998877665', 'mariana.odoo', '0d00#MarQuis_26', 'activo', 'Permisos de Facturación y Contabilidad'),
            (e1_id, None, 'Odoo ERP', 'Jorge Herrera Silva', 'Coordinador de Operaciones', 'jorge.herrera@marketingalterno.pe', '51994433221', 'jorge.herrera', 'H3rr3r4#Od_551', 'activo', 'Módulo de Compras e Inventario'),
            (e1_id, None, 'Office 365', 'Ana Sofía Morales', 'Directora de Cuentas', 'ana.morales@marketingalterno.pe', '51991122334', 'ana.morales@marketingalterno.pe', 'M365#AnaM_2026', 'activo', 'Licencia M365 Business Standard'),
            (e1_id, None, 'Office 365', 'Rodrigo Gómez Flores', 'Ejecutivo Comercial', 'rodrigo.gomez@marketingalterno.pe', '51995566778', 'rodrigo.gomez@marketingalterno.pe', 'G0m3z#Off365_!', 'activo', 'Usa Teams y Excel en la nube'),
            (e1_id, None, 'Synology NAS IT', 'Álvaro Castillo Wong', 'Audiovisual & Motion Designer', 'alvaro.castillo@marketingalterno.pe', '51993322110', 'alvaro.nas', 'N@s_AlvCast#44', 'activo', 'Carpeta compartida /Marketing/Videos4K'),
            (e1_id, None, 'Zoom Enterprise', 'Valeria Paz Soldán', 'Gestora de Clientes VIP', 'valeria.paz@marketingalterno.pe', '51997788990', 'valeria.paz@marketingalterno.pe', 'Z00m#ValPaz_77', 'activo', 'Capacidad 300 participantes'),
            (e2_id, None, 'Zimbra Mail', 'Fernando Cáceres Luna', 'Gerente Comercial Retail', 'fernando.caceres@retailgroup.pe', '51992233445', 'fernando.caceres', 'R3t4il#FerC_26', 'activo', 'Empresa Retail Group'),
            (e2_id, None, 'Odoo ERP', 'Patricia Ramos Vega', 'Analista de Logística', 'patricia.ramos@retailgroup.pe', '51996655443', 'patricia.ramos', '0d00_P4tRam#12', 'activo', 'Módulo Almacén Central'),
            (e1_id, None, 'Zimbra Mail', 'Nuevo Colaborador TI', 'Practicante de Sistemas', 'practicante.ti@marketingalterno.pe', '51990011223', 'practicante.ti', 'T1_Pr4ct#2026!', 'por_crear', 'Clave generada previamente para dar de alta en Zimbra mañana')
        ]

        for u in sample_platform_users:
            cursor.execute('''
                INSERT INTO it_platform_users 
                (empresa_id, marca_id, plataforma, colaborador_nombre, colaborador_cargo, colaborador_email, colaborador_telefono, usuario_login, password_actual, estado, notas, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (u[0], u[1], u[2], u[3], u[4], u[5], u[6], u[7], u[8], u[9], u[10], admin_uid))

    # 6.10 Bóveda IT: Catálogo Maestro de Plataformas
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_plataformas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL UNIQUE,
            tipo_servicio TEXT DEFAULT 'General',
            color TEXT DEFAULT '#00F0FF',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    cursor.execute("SELECT COUNT(*) FROM it_plataformas")
    if cursor.fetchone()[0] == 0:
        default_platforms = [
            ('Zimbra Mail', 'Correo Corporativo', '#00F0FF'),
            ('Odoo ERP', 'ERP / Finanzas', '#A855F7'),
            ('Office 365', 'Cloud / Tenant', '#3B82F6'),
            ('Synology NAS IT', 'Storage / Servidor', '#10B981'),
            ('Zoom Enterprise', 'Comunicaciones', '#2563EB'),
            ('Active Directory', 'Infraestructura TI', '#F59E0B'),
            ('VPN Corporativa', 'Seguridad & Redes', '#EC4899'),
            ('cPanel / Web Hosting', 'Servicios Web', '#8B5CF6'),
            ('Google Workspace', 'Cloud / Correo', '#EF4444'),
            ('GitLab / Repositorios', 'Desarrollo TI', '#F97316'),
        ]
        for p in default_platforms:
            cursor.execute("INSERT OR IGNORE INTO it_plataformas (nombre, tipo_servicio, color) VALUES (?, ?, ?)", p)

    # Asegurar que 'Zimbra' siempre esté presente
    cursor.execute("INSERT OR IGNORE INTO it_plataformas (nombre, tipo_servicio, color) VALUES ('Zimbra', 'Correo Corporativo', '#00F0FF')")

    # 6.11 Bóveda IT: Catálogo Maestro de Cargos / Áreas
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_cargos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nombre TEXT NOT NULL UNIQUE,
            area TEXT DEFAULT 'General',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    cursor.execute("SELECT COUNT(*) FROM it_cargos")
    if cursor.fetchone()[0] == 0:
        default_cargos = [
            ('Jefe de Marketing Digital', 'Marketing'),
            ('Diseñador Gráfico Sr.', 'Diseño'),
            ('Analista de Contenidos', 'Marketing'),
            ('Contador General', 'Finanzas'),
            ('Coordinador de Operaciones', 'Operaciones'),
            ('Director de Cuentas', 'Comercial'),
            ('Ejecutivo Comercial', 'Comercial'),
            ('Audiovisual & Motion Designer', 'Diseño'),
            ('Gestor de Clientes VIP', 'Comercial'),
            ('Gerente Comercial Retail', 'Comercial'),
            ('Analista de Logística', 'Operaciones'),
            ('Analista de Sistemas', 'Sistemas'),
            ('Soporte Técnico TI', 'Sistemas'),
            ('Practicante de Sistemas', 'Sistemas'),
        ]
        for c in default_cargos:
            cursor.execute("INSERT OR IGNORE INTO it_cargos (nombre, area) VALUES (?, ?)", c)

    # 7. Reparación Única: purga de duplicados en papelera generados por un bug antiguo de edición.
    #    Antes se ejecutaba en cada arranque y borraba definitivamente elementos de la papelera.
    if _run_once('trash_dedup_v1_done'):
        cursor.execute('''
            UPDATE actividades SET parent_task_id = NULL
            WHERE parent_task_id IN (
                SELECT a_del.id
                FROM actividades a_del
                JOIN actividades a_act ON a_del.bitacora_id = a_act.bitacora_id 
                    AND TRIM(LOWER(a_del.descripcion)) = TRIM(LOWER(a_act.descripcion))
                    AND (a_act.is_deleted IS NULL OR a_act.is_deleted = 0)
                WHERE a_del.is_deleted = 1
            )
        ''')
        cursor.execute('''
            DELETE FROM actividades 
            WHERE is_deleted = 1 
              AND id IN (
                  SELECT a_del.id
                  FROM actividades a_del
                  JOIN actividades a_act ON a_del.bitacora_id = a_act.bitacora_id 
                      AND TRIM(LOWER(a_del.descripcion)) = TRIM(LOWER(a_act.descripcion))
                      AND (a_act.is_deleted IS NULL OR a_act.is_deleted = 0)
                  WHERE a_del.is_deleted = 1
              )
        ''')

    # 7.1 Limpieza única de referencias huérfanas o cíclicas de parent_task_id
    if _run_once('parent_task_cleanup_v1_done'):
        cursor.execute("UPDATE actividades SET parent_task_id = NULL WHERE parent_task_id = id")
        cursor.execute('''
            UPDATE actividades 
            SET parent_task_id = NULL 
            WHERE parent_task_id IS NOT NULL 
              AND parent_task_id NOT IN (SELECT id FROM actividades)
        ''')

    # 7.2 Corrección única y sincronización de tiempo_total_min en bitácoras
    if _run_once('bitacora_tiempo_total_sync_v1_done'):
        cursor.execute('''
            UPDATE bitacoras SET tiempo_total_min = (
                SELECT COALESCE(SUM(duracion_min), 0)
                FROM actividades
                WHERE bitacora_id = bitacoras.id AND (is_deleted IS NULL OR is_deleted = 0)
            )
        ''')

    # 7.2.5 Limpieza única retroactiva de evidencias duplicadas embebidas en HTML
    if _run_once('evidencias_inline_dedup_v1_done'):
        try:
            cursor.execute("SELECT id, descripcion, evidencias FROM actividades WHERE evidencias IS NOT NULL AND evidencias != '[]' AND (descripcion LIKE '%<img%' OR descripcion LIKE '%/uploads/%')")
            for row in cursor.fetchall():
                r_id, r_desc, r_ev_json = row[0], row[1] or '', row[2] or '[]'
                try:
                    ev_list = json.loads(r_ev_json)
                    if isinstance(ev_list, list) and len(ev_list) > 0:
                        cleaned = []
                        modified = False
                        seen = set()
                        for ev in ev_list:
                            if isinstance(ev, dict) and ev.get('url'):
                                url = ev['url'].strip()
                                if url in seen:
                                    modified = True
                                    continue
                                seen.add(url)
                                fname = os.path.basename(url).split('?')[0]
                                if (url and url in r_desc) or (fname and fname in r_desc):
                                    modified = True
                                    continue
                            cleaned.append(ev)
                        if modified:
                            cursor.execute("UPDATE actividades SET evidencias = ? WHERE id = ?", (json.dumps(cleaned), r_id))
                except Exception:
                    pass
        except Exception as e:
            logger.warning("[DB] Aviso al limpiar duplicados de evidencias: %s", e)

    # 7.3 Cifrado en reposo (AES Fernet) único para contraseñas legadas de la bóveda
    if _run_once('vault_encrypt_legacy_v1_done'):
        try:
            cursor.execute("SELECT id, password_secret FROM it_credentials")
            for row in cursor.fetchall():
                cid, psec = row[0], row[1]
                if psec and not psec.startswith("enc::"):
                    cursor.execute("UPDATE it_credentials SET password_secret = ? WHERE id = ?", (encrypt_vault_secret(psec), cid))

            cursor.execute("SELECT id, password_actual, password_anterior FROM it_platform_users")
            for row in cursor.fetchall():
                pid, pact, pant = row[0], row[1], row[2]
                new_act = encrypt_vault_secret(pact) if (pact and not pact.startswith("enc::")) else pact
                new_ant = encrypt_vault_secret(pant) if (pant and not pant.startswith("enc::")) else pant
                if new_act != pact or new_ant != pant:
                    cursor.execute(
                        "UPDATE it_platform_users SET password_actual = ?, password_anterior = ? WHERE id = ?",
                        (new_act, new_ant, pid),
                    )

            cursor.execute("SELECT id, password FROM quick_links")
            for row in cursor.fetchall():
                lid, lpass = row[0], row[1]
                if lpass and not lpass.startswith("enc::"):
                    cursor.execute("UPDATE quick_links SET password = ? WHERE id = ?", (encrypt_vault_secret(lpass), lid))
        except Exception as e:
            logger.error("[Crypto] Error en migración de contraseñas: %s", e)

    try:
        # Confirmar esquema base ANTES del hot-backup y migraciones versionadas para no bloquear sqlite3.backup()
        conn.commit()
        run_migrations(cursor, conn=conn)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ==================== MIGRACIONES VERSIONADAS ====================
# El esquema base se asegura arriba de forma idempotente (CREATE/ALTER IF NOT EXISTS).
# Los cambios nuevos de datos o esquema deben agregarse aquí como una migración numerada:
# cada una se ejecuta exactamente una vez y queda registrada en `schema_migrations`.

def _mig_001_flag_weak_passwords(cursor):
    """Obliga a cambiar la contraseña a las cuentas que aún usan una contraseña por defecto conocida."""
    rows = cursor.execute("SELECT id, password_hash FROM users WHERE is_active = 1").fetchall()
    for row in rows:
        uid, p_hash = row[0], row[1] or ''
        for weak in WEAK_DEFAULT_PASSWORDS:
            try:
                matches = check_password_hash(p_hash, weak)
            except Exception:
                matches = (p_hash == weak)
            if matches or p_hash == weak:
                cursor.execute("UPDATE users SET must_change_password = 1 WHERE id = ?", (uid,))
                break


def _mig_002_normalize_client_names(cursor):
    """Normaliza espacios múltiples en nombres de clientes existentes tras crear backup automático."""
    rows = cursor.execute(
        "SELECT id, para_cliente FROM actividades WHERE para_cliente IS NOT NULL AND TRIM(para_cliente) != ''"
    ).fetchall()
    for row in rows:
        aid, raw_val = row[0], row[1]
        cleaned = ' '.join(str(raw_val).strip().split())
        if cleaned != raw_val:
            cursor.execute("UPDATE actividades SET para_cliente = ? WHERE id = ?", (cleaned, aid))


def _mig_003_backfill_bitacora_user_ids_and_indexes(cursor):
    """Vincula bitácoras huérfanas con su usuario canónico (respetando ux_bitacoras_user_fecha) y crea índices compuestos."""
    orphans = cursor.execute(
        "SELECT id, fecha, colaborador FROM bitacoras WHERE user_id IS NULL AND colaborador IS NOT NULL AND TRIM(colaborador) != ''"
    ).fetchall()
    for row in orphans:
        b_id, b_fecha, b_colab = row[0], row[1], row[2]
        u_row = cursor.execute(
            "SELECT id FROM users WHERE LOWER(TRIM(full_name)) = LOWER(TRIM(?)) OR LOWER(TRIM(username)) = LOWER(TRIM(?)) LIMIT 1",
            (b_colab, b_colab),
        ).fetchone()
        if not u_row:
            continue
        uid = u_row[0]
        existing = cursor.execute(
            "SELECT id FROM bitacoras WHERE user_id = ? AND fecha = ? LIMIT 1",
            (uid, b_fecha),
        ).fetchone()
        if not existing:
            cursor.execute("UPDATE OR IGNORE bitacoras SET user_id = ? WHERE id = ?", (uid, b_id))

    cursor.execute("CREATE INDEX IF NOT EXISTS idx_bitacoras_fecha_userid ON bitacoras(fecha, user_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_bitacora_deleted_estado ON actividades(bitacora_id, is_deleted, estado)")


def _mig_004_close_completed_continuation_lineages(cursor):
    """
    Migración no destructiva v4 (con snapshot automático previo `pre_mig_v4`):
    1. Añade `rollover_dismissed` e índice `idx_actividades_parent_task_id`.
    2. Marca como `completada` las instancias abiertas previas cuya continuación posterior
       (o actividad idéntica posterior del mismo colaborador) ya fue completada, evitando
       que reaparezcan o fuercen al usuario a completar día por día. Conserva 100% de los
       minutos, horarios, descripciones y evidencias históricas sin borrar ningún registro.
    3. Marca `rollover_dismissed = 1` en ancestros cuyas copias arrastradas ya fueron
       descartadas a la papelera, evitando resurrecciones al vaciar o expirar la papelera.
    """
    from activity_lifecycle import propagate_completion_across_lineage, mark_lineage_rollover_dismissed

    cols = [c[1] for c in cursor.execute("PRAGMA table_info(actividades)").fetchall()]
    if 'rollover_dismissed' not in cols:
        cursor.execute("ALTER TABLE actividades ADD COLUMN rollover_dismissed INTEGER DEFAULT 0")

    cursor.execute("CREATE INDEX IF NOT EXISTS idx_actividades_parent_task_id ON actividades(parent_task_id)")

    now_str = get_peru_now_str()
    completed_ids = [
        r[0]
        for r in cursor.execute(
            "SELECT id FROM actividades WHERE estado = 'completada' AND (is_deleted IS NULL OR is_deleted = 0) ORDER BY id ASC"
        ).fetchall()
    ]
    if completed_ids:
        propagate_completion_across_lineage(cursor, completed_ids, now_str)

    deleted_cont_ids = [
        r[0]
        for r in cursor.execute(
            "SELECT id FROM actividades WHERE is_deleted = 1 AND parent_task_id IS NOT NULL ORDER BY id ASC"
        ).fetchall()
    ]
    if deleted_cont_ids:
        mark_lineage_rollover_dismissed(cursor, deleted_cont_ids)


def _mig_005_create_notas_and_links(cursor):
    """
    Migración no destructiva v5: crea el módulo de Notas & Contexto Operativo
    (`notas` y tabla puente N:M `nota_actividad_vinculos`) junto con sus índices.
    """
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS notas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
            titulo TEXT NOT NULL,
            contenido TEXT DEFAULT '',
            tipo_nota TEXT DEFAULT 'apunte',
            checklist_json TEXT DEFAULT '[]',
            para_cliente TEXT DEFAULT '',
            etiquetas TEXT DEFAULT '[]',
            color_acento TEXT DEFAULT 'slate',
            visibilidad TEXT DEFAULT 'personal',
            shared_with TEXT DEFAULT '[]',
            evidencias TEXT DEFAULT '[]',
            estado TEXT DEFAULT 'activa',
            is_pinned INTEGER DEFAULT 0,
            fecha_recordatorio TEXT,
            is_deleted INTEGER DEFAULT 0,
            deleted_at DATETIME,
            created_by_user_id INTEGER REFERENCES users(id),
            updated_by_user_id INTEGER REFERENCES users(id),
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    ''')

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS nota_actividad_vinculos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nota_id INTEGER NOT NULL REFERENCES notas(id) ON DELETE CASCADE,
            actividad_id INTEGER NOT NULL REFERENCES actividades(id) ON DELETE CASCADE,
            tipo_relacion TEXT DEFAULT 'contexto',
            checklist_item_id TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(nota_id, actividad_id)
        )
    ''')

    cursor.execute("CREATE INDEX IF NOT EXISTS idx_notas_user_estado ON notas(user_id, is_deleted, estado, is_pinned)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_notas_team ON notas(team_id, visibilidad, is_deleted)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_notas_recordatorio ON notas(user_id, fecha_recordatorio, is_deleted)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_nav_nota ON nota_actividad_vinculos(nota_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_nav_actividad ON nota_actividad_vinculos(actividad_id)")


def _mig_006_performance_indexes_and_hygiene(cursor):
    """
    Migración aditiva sin pérdida de datos:
    - Normaliza flags nulos (`is_deleted`) y estados legados (`en_progreso` -> `generada`) para habilitar índices compuestos.
    - Agrega índices faltantes en claves foráneas y consultas críticas (login, equipo, dashboard, notas, bóveda, notificaciones).
    - Retira el índice exacto duplicado `idx_actividades_parent_task_id` (cubierto por el nuevo índice compuesto).
    """
    cursor.execute("UPDATE actividades SET is_deleted = 0 WHERE is_deleted IS NULL")
    cursor.execute("UPDATE notas SET is_deleted = 0 WHERE is_deleted IS NULL")
    cursor.execute("UPDATE bitacoras SET estado = 'generada' WHERE estado = 'en_progreso'")

    # Índices de alto impacto en consultas frecuentes y claves foráneas
    index_ddls = [
        "CREATE INDEX IF NOT EXISTS idx_users_team_active ON users(team_id, is_active)",
        "CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))",
        "CREATE INDEX IF NOT EXISTS idx_users_active_role ON users(is_active, role)",
        "CREATE INDEX IF NOT EXISTS idx_teams_lider ON teams(lider_id)",
        "CREATE INDEX IF NOT EXISTS idx_bitacoras_estado_fecha ON bitacoras(estado, fecha)",
        "CREATE INDEX IF NOT EXISTS idx_bitacoras_apoyo_fecha ON bitacoras(necesita_apoyo, fecha) WHERE necesita_apoyo != 'No'",
        "CREATE INDEX IF NOT EXISTS idx_bitacoras_colab_lower_fecha ON bitacoras(LOWER(TRIM(colaborador)), fecha)",
        "CREATE INDEX IF NOT EXISTS idx_actividades_bitacora_shared ON actividades(bitacora_id, shared_uuid) WHERE shared_uuid IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS idx_actividades_parent_link ON actividades(parent_task_id, tipo_vinculo, bitacora_id) WHERE parent_task_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS idx_actividades_bitacora_del_orden ON actividades(bitacora_id, is_deleted, orden, id)",
        "CREATE INDEX IF NOT EXISTS idx_actividades_cliente ON actividades(is_deleted, para_cliente) WHERE para_cliente IS NOT NULL AND para_cliente != ''",
        "CREATE INDEX IF NOT EXISTS idx_actividades_updated_by ON actividades(updated_by_user_id)",
        "CREATE INDEX IF NOT EXISTS idx_actividades_revisado_por ON actividades(revisado_por)",
        "CREATE INDEX IF NOT EXISTS idx_login_attempts_created ON login_attempts(created_at)",
        "CREATE INDEX IF NOT EXISTS idx_notifications_user_id_desc ON notifications(user_id, id DESC)",
        "CREATE INDEX IF NOT EXISTS idx_it_audit_user_action_time ON it_credential_audit(user_id, action, created_at)",
        "CREATE INDEX IF NOT EXISTS idx_it_credentials_active_emp ON it_credentials(is_active, empresa_id, marca_id)",
        "CREATE INDEX IF NOT EXISTS idx_it_credentials_created_by ON it_credentials(created_by)",
        "CREATE INDEX IF NOT EXISTS idx_platform_users_upsert ON it_platform_users(empresa_id, LOWER(plataforma), LOWER(usuario_login))",
        "CREATE INDEX IF NOT EXISTS idx_platform_users_marca ON it_platform_users(marca_id)",
        "CREATE INDEX IF NOT EXISTS idx_platform_users_created_by ON it_platform_users(created_by)",
        "CREATE INDEX IF NOT EXISTS idx_quicklinks_vis_updated ON quick_links(visibilidad, updated_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_notas_vis_del_estado_upd ON notas(visibilidad, is_deleted, estado, is_pinned DESC, updated_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_buzon_estado_created ON buzon_sugerencias(estado, created_at DESC)",
        "CREATE INDEX IF NOT EXISTS idx_buzon_votos_created ON buzon_sugerencias(votos DESC, created_at DESC)",
    ]
    for ddl in index_ddls:
        cursor.execute(ddl)

    # Índice único idempotente para client_uid: solo se aplica si no existen colisiones históricas
    try:
        cursor.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_actividades_bitacora_client_uid "
            "ON actividades(bitacora_id, client_uid) WHERE client_uid IS NOT NULL"
        )
    except sqlite3.IntegrityError:
        logger.warning("[DB Mig v6] Se omitió ux_actividades_bitacora_client_uid por duplicados históricos existentes")

    try:
        cursor.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_delegations_pair "
            "ON user_delegations(delegate_user_id, target_user_id)"
        )
    except sqlite3.IntegrityError:
        logger.warning("[DB Mig v6] Se omitió ux_delegations_pair por delegaciones duplicadas existentes")

    # Retirar índice duplicado exacto de parent_task_id
    cursor.execute("DROP INDEX IF EXISTS idx_actividades_parent_task_id")
    cursor.execute("PRAGMA optimize")


def _mig_007_vault_sharing_and_platform_audit(cursor):
    """
    Migración no destructiva v7:
    1. Habilita visibilidad 'compartida' y columna `shared_with` en `quick_links`.
    2. Crea tabla `it_platform_user_audit` e índice de auditoría para el Directorio de Cuentas.
    """
    row = cursor.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'quick_links'"
    ).fetchone()
    cols = {c[1] for c in cursor.execute("PRAGMA table_info(quick_links)").fetchall()}
    table_sql = (row[0] or '') if row else ''

    if "'compartida'" not in table_sql or 'shared_with' not in cols:
        cursor.execute("DROP TABLE IF EXISTS quick_links_v7")
        cursor.execute('''
            CREATE TABLE quick_links_v7 (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                titulo TEXT NOT NULL,
                url TEXT NOT NULL,
                categoria TEXT DEFAULT 'General',
                descripcion TEXT,
                icono TEXT DEFAULT 'Link',
                color TEXT DEFAULT '#00F0FF',
                usuario TEXT,
                password TEXT,
                visibilidad TEXT CHECK(visibilidad IN ('personal', 'compartida', 'equipo', 'global')) DEFAULT 'personal',
                shared_with TEXT DEFAULT '[]',
                team_id INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL
            )
        ''')
        shared_expr = "COALESCE(shared_with, '[]')" if 'shared_with' in cols else "'[]'"
        cursor.execute(f'''
            INSERT INTO quick_links_v7 (
                id, user_id, titulo, url, categoria, descripcion, icono, color,
                usuario, password, visibilidad, shared_with, team_id, created_at, updated_at
            )
            SELECT
                id, user_id, titulo, url, categoria, descripcion, icono, color,
                usuario, password,
                CASE WHEN visibilidad IN ('personal', 'compartida', 'equipo', 'global') THEN visibilidad ELSE 'personal' END,
                {shared_expr},
                team_id, created_at, updated_at
            FROM quick_links
        ''')
        cursor.execute("DROP TABLE quick_links")
        cursor.execute("ALTER TABLE quick_links_v7 RENAME TO quick_links")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_quicklinks_user ON quick_links(user_id, visibilidad)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_quicklinks_team ON quick_links(team_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_quicklinks_vis_updated ON quick_links(visibilidad, updated_at DESC)")

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS it_platform_user_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            platform_user_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            action TEXT NOT NULL,
            ip_or_agent TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (platform_user_id) REFERENCES it_platform_users(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_platform_user_audit_pu ON it_platform_user_audit(platform_user_id, created_at DESC)")


MIGRATIONS = [
    (1, 'flag_weak_passwords', _mig_001_flag_weak_passwords),
    (2, 'normalize_existing_client_names', _mig_002_normalize_client_names),
    (3, 'backfill_bitacora_user_ids_and_indexes', _mig_003_backfill_bitacora_user_ids_and_indexes),
    (4, 'close_completed_continuation_lineages', _mig_004_close_completed_continuation_lineages),
    (5, 'create_notas_and_links', _mig_005_create_notas_and_links),
    (6, 'performance_indexes_and_hygiene', _mig_006_performance_indexes_and_hygiene),
    (7, 'vault_sharing_and_platform_audit', _mig_007_vault_sharing_and_platform_audit),
]

EXPECTED_SCHEMA_VERSION = max(v for v, _, _ in MIGRATIONS)


def get_backups_dir():
    base_dir = os.path.dirname(os.path.abspath(DB_PATH))
    backups_dir = os.path.join(base_dir, 'backups')
    os.makedirs(backups_dir, exist_ok=True)
    return backups_dir


def create_hot_backup(reason='manual', max_backups=10):
    """
    Crea un respaldo atómico en caliente de la base SQLite usando la API nativa
    sqlite3.Connection.backup() (seguro con modo WAL y transacciones activas).
    Retorna la ruta absoluta del archivo respaldado o None si no aplica.
    """
    if not DB_PATH or DB_PATH == ':memory:' or not os.path.exists(DB_PATH):
        return None
    try:
        if os.path.getsize(DB_PATH) == 0:
            return None
    except OSError:
        return None

    safe_reason = ''.join(c if c.isalnum() or c in ('_', '-') else '_' for c in str(reason or 'backup'))[:32]
    ts = get_peru_now().strftime('%Y%m%d_%H%M%S')
    backups_dir = get_backups_dir()
    backup_filename = f"bitacora_{safe_reason}_{ts}.db"
    backup_path = os.path.join(backups_dir, backup_filename)

    src_conn = None
    dst_conn = None
    try:
        src_conn = sqlite3.connect(DB_PATH, timeout=30.0)
        dst_conn = sqlite3.connect(backup_path, timeout=30.0)
        src_conn.backup(dst_conn)
        check_res = dst_conn.execute("PRAGMA quick_check").fetchone()
        if not check_res or check_res[0] != 'ok':
            raise RuntimeError(f"quick_check falló en respaldo: {check_res}")
        logger.info("[DB Backup] Respaldo en caliente creado y verificado: %s", backup_path)
    except Exception as e:
        logger.warning("[DB Backup] No se pudo crear respaldo automático (%s): %s", reason, e)
        try:
            if os.path.exists(backup_path):
                os.remove(backup_path)
        except OSError:
            pass
        return None
    finally:
        if dst_conn:
            try:
                dst_conn.close()
            except Exception:
                pass
        if src_conn:
            try:
                src_conn.close()
            except Exception:
                pass

    # Rotación automática: conservar los últimos max_backups archivos .db
    try:
        files = [
            os.path.join(backups_dir, f)
            for f in os.listdir(backups_dir)
            if f.startswith('bitacora_') and f.endswith('.db')
        ]
        files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
        for old_file in files[max_backups:]:
            try:
                os.remove(old_file)
            except OSError:
                pass
    except Exception as e:
        logger.warning("[DB Backup] Error rotando respaldos antiguos: %s", e)

    return backup_path


def list_backups():
    """Lista los respaldos disponibles en el directorio de backups ordenados del más reciente al más antiguo."""
    backups_dir = get_backups_dir()
    result = []
    try:
        for fname in os.listdir(backups_dir):
            if not (fname.startswith('bitacora_') and fname.endswith('.db')):
                continue
            fpath = os.path.join(backups_dir, fname)
            try:
                st = os.stat(fpath)
                result.append({
                    'filename': fname,
                    'size_bytes': st.st_size,
                    'created_at': datetime.fromtimestamp(st.st_mtime, PERU_TZ).strftime('%Y-%m-%d %H:%M:%S')
                    if PERU_TZ else datetime.fromtimestamp(st.st_mtime).strftime('%Y-%m-%d %H:%M:%S'),
                })
            except OSError:
                continue
        result.sort(key=lambda x: x['created_at'], reverse=True)
    except Exception:
        pass
    return result


def run_migrations(cursor, conn=None):
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )
    ''')
    if conn is not None:
        conn.commit()
    applied = {r[0] for r in cursor.execute("SELECT version FROM schema_migrations").fetchall()}
    pending = [(v, n, fn) for (v, n, fn) in MIGRATIONS if v not in applied]
    if pending:
        # Antes de aplicar cualquier migración nueva, tomar snapshot verificado de seguridad
        backup_path = create_hot_backup(reason=f"pre_mig_v{pending[0][0]}")
        has_existing_data = bool(DB_PATH and DB_PATH != ':memory:' and os.path.exists(DB_PATH) and os.path.getsize(DB_PATH) > 0)
        if is_production_mode() and has_existing_data and not backup_path:
            raise RuntimeError(f"Abortando migración v{pending[0][0]}: no se pudo generar respaldo previo verificado.")
    for version, name, fn in pending:
        try:
            fn(cursor)
            cursor.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                (version, name, get_peru_now_str()),
            )
            if conn is not None:
                conn.commit()
            logger.info("[DB] Migración %s (%s) aplicada", version, name)
        except Exception:
            if conn is not None:
                conn.rollback()
            raise


def get_schema_version():
    conn = _new_connection()
    try:
        row = conn.execute("SELECT MAX(version) FROM schema_migrations").fetchone()
        return row[0] or 0
    except sqlite3.Error:
        return 0
    finally:
        conn.close()


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO)
    init_db()
    logger.info("Base de datos y usuarios/equipos inicializados correctamente en %s", DB_PATH)
