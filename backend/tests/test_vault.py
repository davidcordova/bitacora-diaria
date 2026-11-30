"""Bóveda IT: las contraseñas solo se entregan con un desbloqueo vigente (PIN/contraseña)."""
from conftest import bearer


def _empresa(client, h):
    r = client.post('/api/it-vault/empresas', json={'nombre': 'Empresa Test Bóveda'}, headers=h)
    if r.status_code == 201:
        return r.json['id']
    return [e for e in client.get('/api/it-vault/empresas', headers=h).json if e['nombre'] == 'Empresa Test Bóveda'][0]['id']


def _unlock(client, user):
    r = client.post('/api/it-vault/verify-unlock', json={'user_id': user['user']['id'], 'password': user['password']}, headers=user['h'])
    assert r.status_code == 200, r.get_data(as_text=True)
    return r.json['vault_token']


def test_platform_user_passwords_require_unlock(client, make_user):
    u = make_user(role='lider')
    emp = _empresa(client, u['h'])
    r = client.post('/api/it-vault/platform-users', json={
        'empresa_id': emp, 'plataforma': 'Zimbra', 'colaborador_nombre': 'Colab Uno',
        'usuario_login': 'colab.uno', 'password_actual': 'S3creta#Zimbra',
    }, headers=u['h'])
    assert r.status_code in (200, 201), r.get_data(as_text=True)

    # Bloqueada: sin contraseña en claro, pero indica que existe
    rows = client.get('/api/it-vault/platform-users', headers=u['h']).json
    row = [x for x in rows if x['usuario_login'] == 'colab.uno'][0]
    assert row['password_actual'] is None
    assert row['secret_locked'] is True and row['has_password_actual'] is True

    token = _unlock(client, u)
    rows = client.get('/api/it-vault/platform-users', headers={**u['h'], 'X-Vault-Token': token}).json
    row = [x for x in rows if x['usuario_login'] == 'colab.uno'][0]
    assert row['password_actual'] == 'S3creta#Zimbra'
    assert row['secret_locked'] is False

    # Editar desde un formulario bloqueado (contraseña vacía) NO borra la guardada
    r = client.put('/api/it-vault/platform-users/%s' % row['id'], json={'password_actual': '', 'notas': 'editado'}, headers=u['h'])
    assert r.status_code == 200
    rows = client.get('/api/it-vault/platform-users', headers={**u['h'], 'X-Vault-Token': token}).json
    assert [x for x in rows if x['id'] == row['id']][0]['password_actual'] == 'S3creta#Zimbra'

    # Exportar contraseñas exige desbloqueo
    assert client.get('/api/it-vault/platform-users/export?include_passwords=1', headers=u['h']).status_code == 403
    r = client.get('/api/it-vault/platform-users/export?include_passwords=1', headers={**u['h'], 'X-Vault-Token': token})
    assert r.status_code == 200


def test_vault_token_is_bound_to_user(client, make_user):
    a, b = make_user(role='lider'), make_user(role='lider')
    emp = _empresa(client, a['h'])
    r = client.post('/api/it-vault/credentials', json={
        'empresa_id': emp, 'plataforma': 'NAS', 'usuario_login': 'root', 'password_secret': 'N4s#Root',
        'created_by': 999,  # el servidor lo reemplaza por el usuario autenticado
        'permissions': [{'user_id': b['user']['id'], 'can_view': True, 'can_edit': False}],
    }, headers=a['h'])
    assert r.status_code in (200, 201), r.get_data(as_text=True)
    token_a = _unlock(client, a)
    # B usando el token de A: sigue bloqueado aunque tenga permiso de vista
    rows = client.get('/api/it-vault/credentials?user_id=%s' % b['user']['id'], headers={**b['h'], 'X-Vault-Token': token_a}).json
    assert rows and all(r['password_secret'] is None for r in rows)
    rows = client.get('/api/it-vault/credentials?user_id=%s' % a['user']['id'], headers={**a['h'], 'X-Vault-Token': token_a}).json
    assert any(r['password_secret'] == 'N4s#Root' for r in rows)


def test_wrong_unlock_does_not_log_out_and_is_rate_limited(client, make_user):
    u = make_user()
    for _ in range(5):
        r = client.post('/api/it-vault/verify-unlock', json={'user_id': u['user']['id'], 'password': 'mala'}, headers=u['h'])
        assert r.status_code == 400  # 401 cerraría la sesión en el cliente
    r = client.post('/api/it-vault/verify-unlock', json={'user_id': u['user']['id'], 'password': u['password']}, headers=u['h'])
    assert r.status_code == 429
    # La sesión sigue siendo válida
    assert client.get('/api/notifications?user_id=%s' % u['user']['id'], headers=u['h']).status_code == 200


def test_pin_unlock(client, make_user):
    u = make_user()
    r = client.post('/api/it-vault/set-pin', json={'user_id': u['user']['id'], 'current_password': u['password'], 'new_pin': '4826'}, headers=u['h'])
    assert r.status_code == 200
    r = client.post('/api/it-vault/verify-unlock', json={'user_id': u['user']['id'], 'pin': '4826'}, headers=bearer(u['token']))
    assert r.status_code == 200 and r.json['vault_token']
    assert r.json['expires_in'] == 900


def test_platform_users_open_for_support_delete_restricted_and_audited(client, make_user):
    from database import get_db

    lider = make_user(role='lider')
    soporte = make_user(role='analista')
    emp = _empresa(client, lider['h'])

    # Soporte Técnico puede listar, crear, editar, resetear y auditar cuentas de plataforma
    r_create = client.post('/api/it-vault/platform-users', json={
        'empresa_id': emp,
        'plataforma': 'Zimbra',
        'colaborador_nombre': 'Usuario Final 1',
        'usuario_login': 'usuario.final1',
        'password_actual': 'ClaveInicial#1',
    }, headers=soporte['h'])
    assert r_create.status_code == 201, r_create.get_data(as_text=True)
    pu_id = r_create.json['id']

    r_list = client.get('/api/it-vault/platform-users', headers=soporte['h'])
    assert r_list.status_code == 200
    assert any(x['id'] == pu_id for x in r_list.json)

    r_upd = client.put(f'/api/it-vault/platform-users/{pu_id}', json={
        'notas': 'Actualizado por soporte',
    }, headers=soporte['h'])
    assert r_upd.status_code == 200

    r_rst = client.post(f'/api/it-vault/platform-users/{pu_id}/reset-password', json={}, headers=soporte['h'])
    assert r_rst.status_code == 200 and r_rst.json['new_password']

    r_aud = client.post(f'/api/it-vault/platform-users/{pu_id}/audit', json={'action': 'view_password'}, headers=soporte['h'])
    assert r_aud.status_code == 201

    conn = get_db()
    actions = {
        r['action']
        for r in conn.execute(
            "SELECT action FROM it_platform_user_audit WHERE platform_user_id = ?",
            (pu_id,),
        ).fetchall()
    }
    assert {'create', 'update', 'reset_password', 'view_password'}.issubset(actions)

    # Soporte NO puede eliminar definitivo; líder/admin sí
    assert client.delete(f'/api/it-vault/platform-users/{pu_id}', headers=soporte['h']).status_code == 403
    assert client.delete(f'/api/it-vault/platform-users/{pu_id}', headers=lider['h']).status_code == 200


def test_master_credentials_restricted_even_for_other_leaders(client, admin, make_user):
    lider_a = make_user(role='lider')
    lider_b = make_user(role='lider')
    analista = make_user(role='analista')
    emp = _empresa(client, admin['h'])

    r_cred = client.post('/api/it-vault/credentials', json={
        'empresa_id': emp,
        'plataforma': 'Firewall Core',
        'usuario_login': 'fwadmin',
        'password_secret': 'Fw#Core99',
    }, headers=lider_a['h'])
    assert r_cred.status_code == 201
    cred_id = r_cred.json['id']

    # Otro líder sin permiso explícito NO la ve ni puede editar, ver permisos o eliminar
    assert all(c['id'] != cred_id for c in client.get('/api/it-vault/credentials', headers=lider_b['h']).json)
    assert client.put(f'/api/it-vault/credentials/{cred_id}', json={'notas': 'hack'}, headers=lider_b['h']).status_code == 403
    assert client.get(f'/api/it-vault/credentials/{cred_id}/permissions', headers=lider_b['h']).status_code == 403
    assert client.put(f'/api/it-vault/credentials/{cred_id}/permissions', json={'permissions': []}, headers=lider_b['h']).status_code == 403
    assert client.delete(f'/api/it-vault/credentials/{cred_id}', headers=lider_b['h']).status_code == 403

    # Admin sí ve la credencial
    assert any(c['id'] == cred_id for c in client.get('/api/it-vault/credentials', headers=admin['h']).json)

    # Creador otorga solo lectura (can_view=True, can_edit=False) a analista
    r_perm = client.put(
        f'/api/it-vault/credentials/{cred_id}/permissions',
        json={'permissions': [{'user_id': analista['user']['id'], 'can_view': True, 'can_edit': False}]},
        headers=lider_a['h'],
    )
    assert r_perm.status_code == 200
    rows_an = client.get('/api/it-vault/credentials', headers=analista['h']).json
    match = [c for c in rows_an if c['id'] == cred_id]
    assert len(match) == 1
    assert match[0]['can_view'] is True
    assert match[0]['can_edit'] is False
    assert match[0]['can_manage_permissions'] is False
    assert client.put(f'/api/it-vault/credentials/{cred_id}', json={'notas': 'no edit'}, headers=analista['h']).status_code == 403


def test_quick_links_personal_and_shared_with_specific_users(client, admin, make_user):
    u_a = make_user(role='analista')
    u_b = make_user(role='analista')
    u_c = make_user(role='analista')
    lider = make_user(role='lider')

    # 1. Personal: estrictamente privado (ni B, ni líder, ni admin lo ven)
    r_ql = client.post('/api/quick-links', json={
        'titulo': 'Panel Hosting Propio',
        'url': 'https://panel.example.com',
        'usuario': 'owner',
        'password': 'MiClavePersonal#1',
        'visibilidad': 'personal',
    }, headers=u_a['h'])
    assert r_ql.status_code == 201
    ql_id = r_ql.json['id']
    assert r_ql.json['can_manage'] is True

    assert all(x['id'] != ql_id for x in client.get('/api/quick-links', headers=u_b['h']).json)
    assert all(x['id'] != ql_id for x in client.get('/api/quick-links', headers=lider['h']).json)
    assert all(x['id'] != ql_id for x in client.get('/api/quick-links', headers=admin['h']).json)
    assert client.put(f'/api/quick-links/{ql_id}', json={'titulo': 'Hack'}, headers=u_b['h']).status_code == 403
    assert client.delete(f'/api/quick-links/{ql_id}', headers=admin['h']).status_code == 403

    # 2. Compartir solo con Usuario B -> B lo ve en solo lectura; C y Admin no lo ven
    r_share = client.put(f'/api/quick-links/{ql_id}', json={
        'visibilidad': 'compartida',
        'shared_with': [u_b['user']['id']],
    }, headers=u_a['h'])
    assert r_share.status_code == 200
    assert r_share.json['shared_with'] == [u_b['user']['id']]

    links_b_locked = client.get('/api/quick-links', headers=u_b['h']).json
    shared_b = [x for x in links_b_locked if x['id'] == ql_id][0]
    assert shared_b['can_manage'] is False
    assert shared_b['password'] is None and shared_b['secret_locked'] is True

    assert all(x['id'] != ql_id for x in client.get('/api/quick-links', headers=u_c['h']).json)
    assert all(x['id'] != ql_id for x in client.get('/api/quick-links', headers=admin['h']).json)

    # Invitado B no puede editar ni eliminar el acceso compartido
    assert client.put(f'/api/quick-links/{ql_id}', json={'titulo': 'Editado por B'}, headers=u_b['h']).status_code == 403
    assert client.delete(f'/api/quick-links/{ql_id}', headers=u_b['h']).status_code == 403

    # Con desbloqueo propio, B puede ver la clave compartida
    token_b = _unlock(client, u_b)
    links_b_unlocked = client.get('/api/quick-links', headers={**u_b['h'], 'X-Vault-Token': token_b}).json
    shared_b_u = [x for x in links_b_unlocked if x['id'] == ql_id][0]
    assert shared_b_u['password'] == 'MiClavePersonal#1'
    assert shared_b_u['secret_locked'] is False


def test_vault_forms_minimal_optional_fields(client, make_user):
    u = make_user(role='analista')

    # 1. QuickLink: solo título (sin URL), y normalización de URL sin esquema
    r_ql_min = client.post('/api/quick-links', json={'titulo': 'Acceso sin URL'}, headers=u['h'])
    assert r_ql_min.status_code == 201, r_ql_min.get_data(as_text=True)
    assert r_ql_min.json['url'] == ''

    r_ql_norm = client.post('/api/quick-links', json={
        'titulo': 'Intranet',
        'url': 'intranet.empresa.pe',
    }, headers=u['h'])
    assert r_ql_norm.status_code == 201
    assert r_ql_norm.json['url'] == 'https://intranet.empresa.pe'

    # 2. Bóveda Maestra: sin empresa_id y con solo token o solo usuario
    r_cred_token = client.post('/api/it-vault/credentials', json={
        'plataforma': 'OpenAI API',
        'password_secret': 'sk-test-1234',
    }, headers=u['h'])
    assert r_cred_token.status_code == 201, r_cred_token.get_data(as_text=True)

    r_cred_user = client.post('/api/it-vault/credentials', json={
        'plataforma': 'Consola AWS',
        'usuario_login': 'aws-ops',
    }, headers=u['h'])
    assert r_cred_user.status_code == 201, r_cred_user.get_data(as_text=True)

    # 3. Directorio de cuentas: sin empresa_id, sin usuario_login y sin password_actual
    r_pu_min = client.post('/api/it-vault/platform-users', json={
        'plataforma': 'ERP',
        'colaborador_nombre': 'Nuevo Ingreso',
        'estado': 'por_crear',
    }, headers=u['h'])
    assert r_pu_min.status_code == 201, r_pu_min.get_data(as_text=True)
    assert r_pu_min.json['empresa_nombre']
    assert r_pu_min.json['usuario_login'] == ''
    assert r_pu_min.json['password_actual'] == ''
