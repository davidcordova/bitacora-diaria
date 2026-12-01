"""Pruebas de regresión para vulnerabilidades y errores de lógica resueltos en la auditoría profunda."""
import base64
import hashlib
import urllib.parse

from database import get_db


def test_mcp_rbac_isolation_and_oauth_hardening(client, admin, make_user):
    analista = make_user(role='analista')
    other = make_user(role='analista')

    # Crear notas de prueba: personal del admin, compartida entre analistas, equipo y equipo en papelera
    r_adm_priv = client.post('/api/notas', json={
        'titulo': 'Admin Secreto Personal',
        'contenido': '<p>Clave interna</p>',
        'visibilidad': 'personal',
    }, headers=admin['h'])
    assert r_adm_priv.status_code == 201
    adm_priv_id = r_adm_priv.json['nota']['id']

    r_shared = client.post('/api/notas', json={
        'titulo': 'Nota Compartida Privada',
        'contenido': '<p>Solo entre dos</p>',
        'visibilidad': 'compartida',
        'shared_with': [other['user']['id']],
    }, headers=analista['h'])
    assert r_shared.status_code == 201
    shared_id = r_shared.json['nota']['id']

    r_team_ok = client.post('/api/notas', json={
        'titulo': 'Nota Equipo Visible',
        'contenido': '<p>Manual operativo</p>',
        'visibilidad': 'equipo',
    }, headers=admin['h'])
    assert r_team_ok.status_code == 201
    team_ok_id = r_team_ok.json['nota']['id']

    r_team_del = client.post('/api/notas', json={
        'titulo': 'Nota Equipo Papelera',
        'contenido': '<p>En papelera</p>',
        'visibilidad': 'equipo',
    }, headers=admin['h'])
    assert r_team_del.status_code == 201
    team_del_id = r_team_del.json['nota']['id']
    assert client.delete(f'/api/notas/{team_del_id}', headers=admin['h']).status_code == 200

    # Vincular nota personal del admin a una actividad del admin y verificar que MCP nunca la embebe
    r_act = client.post('/api/actividades', json={
        'fecha': '2026-11-30',
        'user_id': admin['user']['id'],
        'colaborador': admin['user']['full_name'],
        'hora_inicio': '09:00',
        'duracion_min': 30,
        'tipo_trabajo': 'Gestión',
        'descripcion': 'Actividad auditada MCP',
        'estado': 'en_proceso',
        'nota_ids': [adm_priv_id, team_ok_id],
    }, headers=admin['h'])
    assert r_act.status_code in (200, 201)

    cfg = client.get('/api/admin/mcp/config', headers=admin['h']).json
    mcp_key = cfg['api_key']
    mcp_headers = {'X-MCP-API-Key': mcp_key}

    try:
        # 1. Cuando MCP está apagado, Bearer tokens (incluso admin) y OAuth authorize reciben 403
        client.post('/api/admin/mcp/config', json={'enabled': False, 'access_mode': 'read_only'}, headers=admin['h'])
        assert client.post('/api/mcp', json={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, headers=analista['h']).status_code == 403
        assert client.post('/api/mcp', json={'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}, headers=admin['h']).status_code == 403
        assert client.post('/api/mcp/query', json={'tool': 'resumen_ejecutivo_equipo', 'arguments': {}}, headers=analista['h']).status_code == 403
        assert client.get('/api/mcp/oauth/authorize?redirect_uri=https://gemini.google.com/cb').status_code == 403

        # 2. Encendido en read_only: analista sigue bloqueado (403); admin lectura OK pero escritura bloqueada
        client.post('/api/admin/mcp/config', json={'enabled': True, 'access_mode': 'read_only'}, headers=admin['h'])
        assert client.post('/api/mcp', json={'jsonrpc': '2.0', 'id': 3, 'method': 'tools/list'}, headers=analista['h']).status_code == 403
        assert client.post('/api/mcp/query', json={'tool': 'resumen_ejecutivo_equipo', 'arguments': {}}, headers=analista['h']).status_code == 403

        r_adm_write = client.post('/api/mcp/query', json={
            'tool': 'registrar_actividad_bitacora',
            'arguments': {'colaborador': analista['user']['username'], 'descripcion': 'Intento read_only admin'},
        }, headers=admin['h'])
        assert r_adm_write.status_code == 403

        # 3. Aislamiento de notas MCP: solo 'equipo' activo (ni personal admin, ni compartida, ni papelera)
        r_search = client.post('/api/mcp', json={
            'jsonrpc': '2.0',
            'id': 4,
            'method': 'tools/call',
            'params': {'name': 'buscar_notas', 'arguments': {}},
        }, headers=mcp_headers)
        assert r_search.status_code == 200
        ids = {n['id'] for n in r_search.json['result']['structuredContent']['notas']}
        assert team_ok_id in ids
        assert adm_priv_id not in ids
        assert shared_id not in ids
        assert team_del_id not in ids

        for blocked_id in (adm_priv_id, shared_id, team_del_id):
            r_ctx = client.post('/api/mcp', json={
                'jsonrpc': '2.0',
                'id': 5,
                'method': 'tools/call',
                'params': {'name': 'obtener_nota_contexto', 'arguments': {'nota_id': blocked_id}},
            }, headers=mcp_headers)
            assert r_ctx.json['result']['isError'] is True

        r_acts = client.post('/api/mcp/query', json={
            'tool': 'consultar_actividades',
            'arguments': {'fecha_desde': '2026-11-30', 'fecha_hasta': '2026-11-30'},
        }, headers=mcp_headers)
        assert r_acts.status_code == 200
        act_matches = [a for a in r_acts.json['result']['actividades'] if a['descripcion'] == 'Actividad auditada MCP']
        assert act_matches
        embedded_ids = {n['id'] for n in act_matches[0].get('notas_vinculadas', [])}
        assert team_ok_id in embedded_ids
        assert adm_priv_id not in embedded_ids

        # 4. OAuth hardening: sin PKCE ni client_secret falla; con PKCE es de un solo uso
        r_no_pkce = client.post('/api/mcp/oauth/authorize', data={
            'response_type': 'code',
            'client_id': 'bitacora-mcp',
            'redirect_uri': 'https://gemini.google.com/cb',
            'mcp_api_key': mcp_key,
        })
        assert r_no_pkce.status_code == 302
        bad_code = urllib.parse.parse_qs(urllib.parse.urlparse(r_no_pkce.headers['Location']).query)['code'][0]
        r_tok_bad = client.post('/api/mcp/oauth/token', data={
            'grant_type': 'authorization_code',
            'code': bad_code,
        })
        assert r_tok_bad.status_code == 400

        verifier = 'verifier-audit-pkce-secret-0123456789'
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode('ascii')).digest()).rstrip(b'=').decode('ascii')
        r_pkce = client.post('/api/mcp/oauth/authorize', data={
            'response_type': 'code',
            'client_id': 'bitacora-mcp',
            'redirect_uri': 'https://gemini.google.com/cb',
            'code_challenge': challenge,
            'code_challenge_method': 'S256',
            'mcp_api_key': mcp_key,
        })
        assert r_pkce.status_code == 302
        pkce_code = urllib.parse.parse_qs(urllib.parse.urlparse(r_pkce.headers['Location']).query)['code'][0]
        assert client.post('/api/mcp/oauth/token', data={
            'grant_type': 'authorization_code', 'code': pkce_code, 'code_verifier': verifier,
        }).status_code == 200
        # Replay del mismo código debe fallar
        assert client.post('/api/mcp/oauth/token', data={
            'grant_type': 'authorization_code', 'code': pkce_code, 'code_verifier': verifier,
        }).status_code == 400
    finally:
        client.post('/api/admin/mcp/config', json={'enabled': True, 'access_mode': 'read_only'}, headers=admin['h'])


def test_vault_import_preserves_passwords_and_blocks_non_manager_catalogs(client, admin, make_user):
    analista = make_user(role='analista')
    emp_id = client.post('/api/it-vault/empresas', json={'nombre': 'Empresa Import Safe'}, headers=admin['h']).json['id']
    r_pu = client.post('/api/it-vault/platform-users', json={
        'empresa_id': emp_id,
        'plataforma': 'Zimbra',
        'colaborador_nombre': 'Cuenta Real',
        'usuario_login': 'cuenta.real@mkt.pe',
        'password_actual': 'ClaveReal#99',
    }, headers=admin['h'])
    assert r_pu.status_code == 201
    pu_id = r_pu.json['id']

    # Importación crear_o_actualizar con password_actual vacío NO debe sobrescribir la contraseña real
    r_imp = client.post('/api/it-vault/platform-users/import', json={
        'modo': 'crear_o_actualizar',
        'rows': [{
            'empresa': 'Empresa Import Safe',
            'plataforma': 'Zimbra',
            'colaborador_nombre': 'Cuenta Real Editada',
            'usuario_login': 'cuenta.real@mkt.pe',
            'password_actual': '',
            'notas': 'Actualizado sin borrar clave',
        }],
    }, headers=admin['h'])
    assert r_imp.status_code == 200 and r_imp.json['actualizados'] == 1

    tok = client.post('/api/it-vault/verify-unlock', json={
        'user_id': admin['user']['id'], 'password': 'AdminPass#2026',
    }, headers=admin['h']).json['vault_token']
    rows = client.get('/api/it-vault/platform-users', headers={**admin['h'], 'X-Vault-Token': tok}).json
    target = [x for x in rows if x['id'] == pu_id][0]
    assert target['password_actual'] == 'ClaveReal#99'
    assert target['colaborador_nombre'] == 'Cuenta Real Editada'

    # Analista no puede crear empresa nueva mediante importación masiva
    r_imp_bad = client.post('/api/it-vault/platform-users/import', json={
        'modo': 'crear_o_actualizar',
        'rows': [{
            'empresa': 'Empresa Fantasma Analista',
            'plataforma': 'Zimbra',
            'colaborador_nombre': 'Alguien',
            'usuario_login': 'alguien',
        }],
    }, headers=analista['h'])
    assert r_imp_bad.status_code == 200
    assert r_imp_bad.json['creados'] == 0
    assert r_imp_bad.json['errores']
    assert all(e['nombre'] != 'Empresa Fantasma Analista' for e in client.get('/api/it-vault/empresas', headers=admin['h']).json)

    # URLs peligrosas y auditoría de credenciales sin permiso
    assert client.post('/api/it-vault/credentials', json={
        'empresa_id': emp_id,
        'plataforma': 'Panel',
        'url_acceso': 'javascript:alert(1)',
        'usuario_login': 'u',
    }, headers=admin['h']).status_code == 400
    assert client.post('/api/quick-links', json={
        'titulo': 'Bad Link',
        'url': 'javascript:alert(1)',
    }, headers=analista['h']).status_code == 400

    cred_id = client.post('/api/it-vault/credentials', json={
        'empresa_id': emp_id,
        'plataforma': 'Panel Seguro',
        'url_acceso': 'https://panel.mkt.pe',
        'usuario_login': 'root',
        'password_secret': 'Root#123',
    }, headers=admin['h']).json['id']
    assert client.post(f'/api/it-vault/credentials/{cred_id}/audit', json={'action': 'view_password'}, headers=analista['h']).status_code == 403
    assert client.post(f'/api/it-vault/credentials/{cred_id}/audit', json={'action': 'invalid_evt'}, headers=admin['h']).status_code == 400


def test_activity_idor_parent_review_and_teamless_leader(client, admin, make_user):
    victim = make_user(role='analista')
    attacker = make_user(role='analista')
    teamless_lider = make_user(role='lider')

    # Víctima tiene tarea pendiente ayer
    r_v = client.post('/api/actividades', json={
        'fecha': '2026-11-28',
        'user_id': victim['user']['id'],
        'colaborador': victim['user']['full_name'],
        'hora_inicio': '10:00',
        'duracion_min': 45,
        'tipo_trabajo': 'Desarrollo',
        'descripcion': 'Pendiente confidencial víctima',
        'estado': 'pendiente',
    }, headers=victim['h'])
    assert r_v.status_code in (200, 201)
    v_act_id = r_v.json['actividad']['id']

    # IDOR importar-pendientes: user_id propio + colaborador víctima NO devuelve tarea víctima
    r_imp = client.post('/api/actividades/importar-pendientes', json={
        'user_id': attacker['user']['id'],
        'colaborador': victim['user']['full_name'],
        'target_fecha': '2026-11-30',
    }, headers=attacker['h'])
    assert r_imp.status_code == 200
    assert all(p['id'] != v_act_id for p in r_imp.json['pendientes'])

    # Líder sin equipo no ve tareas de terceros en pendientes, referencias ni dashboard/stats
    assert all(p['id'] != v_act_id for p in client.get('/api/actividades/pendientes', headers=teamless_lider['h']).json)
    assert all(r['id'] != v_act_id for r in client.get('/api/actividades/referencias', headers=teamless_lider['h']).json)
    stats = client.get('/api/dashboard/stats', headers=teamless_lider['h']).json
    assert stats['resumen']['total_bitacoras'] == 0

    # parent_task_id de otro usuario inaccesible -> 403
    r_bad_parent = client.post('/api/actividades', json={
        'fecha': '2026-11-30',
        'user_id': attacker['user']['id'],
        'colaborador': attacker['user']['full_name'],
        'hora_inicio': '11:00',
        'duracion_min': 20,
        'tipo_trabajo': 'Desarrollo',
        'descripcion': 'Hija no autorizada',
        'parent_task_id': v_act_id,
        'estado': 'en_proceso',
    }, headers=attacker['h'])
    assert r_bad_parent.status_code == 403

    # PATCH duracion_min no numérico -> 400
    r_own = client.post('/api/actividades', json={
        'fecha': '2026-11-30',
        'user_id': attacker['user']['id'],
        'colaborador': attacker['user']['full_name'],
        'hora_inicio': '11:00',
        'duracion_min': 20,
        'tipo_trabajo': 'Desarrollo',
        'descripcion': 'Propia válida',
        'estado': 'en_proceso',
    }, headers=attacker['h'])
    own_id = r_own.json['actividad']['id']
    assert client.patch(f'/api/actividades/{own_id}', json={'duracion_min': 'abc'}, headers=attacker['h']).status_code == 400

    # Revisión de tarea compartida entre distintos equipos: líder A no aprueba copia del equipo B
    t_a_id = client.post('/api/admin/teams', json={'nombre': 'Equipo Rev A'}, headers=admin['h']).json['team_id']
    t_b_id = client.post('/api/admin/teams', json={'nombre': 'Equipo Rev B'}, headers=admin['h']).json['team_id']
    lid_a = make_user(role='lider', team_id=t_a_id)
    client.put(f'/api/admin/teams/{t_a_id}', json={'lider_id': lid_a['user']['id']}, headers=admin['h'])
    mem_a = make_user(role='analista', team_id=t_a_id)
    mem_b = make_user(role='analista', team_id=t_b_id)

    r_sh = client.post('/api/actividades', json={
        'fecha': '2026-11-30',
        'user_id': mem_a['user']['id'],
        'colaborador': mem_a['user']['full_name'],
        'hora_inicio': '14:00',
        'duracion_min': 30,
        'tipo_trabajo': 'Soporte',
        'descripcion': 'Tarea compartida inter-equipo',
        'estado': 'en_revision',
        'shared_with': [mem_b['user']['id']],
    }, headers=mem_a['h'])
    assert r_sh.status_code in (200, 201)
    sh_act_a = r_sh.json['actividad']['id']

    assert client.post(f'/api/actividades/{sh_act_a}/revision', json={'decision': 'aprobada_cerrada'}, headers=lid_a['h']).status_code == 200
    b_rows = client.get('/api/bitacoras?fecha=2026-11-30', headers=mem_b['h']).json
    mem_b_act = [a for b in b_rows if b['user_id'] == mem_b['user']['id'] for a in b['actividades'] if a['descripcion'] == 'Tarea compartida inter-equipo'][0]
    assert mem_b_act['estado'] == 'en_revision'


def test_notas_buzon_admin_security_and_nh3(client, admin, make_user):
    u1 = make_user(role='analista')
    u2 = make_user(role='analista')
    other_team_id = client.post('/api/admin/teams', json={'nombre': 'Equipo Privado Notas'}, headers=admin['h']).json['team_id']

    # 1. Notas: inyección team_id ajeno bloqueada, limpiar shared_with, papelera protegida
    assert client.post('/api/notas', json={
        'titulo': 'Inyección equipo',
        'visibilidad': 'equipo',
        'team_id': other_team_id,
    }, headers=u1['h']).status_code == 403

    r_n = client.post('/api/notas', json={
        'titulo': 'Nota Compartida Test',
        'visibilidad': 'compartida',
        'shared_with': [u2['user']['id']],
    }, headers=u1['h'])
    assert r_n.status_code == 201
    nid = r_n.json['nota']['id']
    r_upd = client.put(f'/api/notas/{nid}', json={'shared_with': []}, headers=u1['h'])
    assert r_upd.status_code == 200 and r_upd.json['nota']['shared_with'] == []

    # Recompartir y mover a papelera: u2 no puede restaurarla
    client.put(f'/api/notas/{nid}', json={'shared_with': [u2['user']['id']]}, headers=u1['h'])
    client.delete(f'/api/notas/{nid}', headers=u1['h'])
    assert client.post(f'/api/notas/{nid}/restaurar', headers=u2['h']).status_code == 403

    # 2. Buzón sin body JSON & votar inexistente
    sug_id = client.post('/api/sugerencias', json={'titulo': 'S1', 'descripcion': 'Desc'}, headers=u1['h']).json['sugerencia']['id']
    assert client.post('/api/sugerencias/999999/votar', headers=u1['h']).status_code == 404
    assert client.delete(f'/api/sugerencias/{sug_id}', headers=u1['h']).status_code == 200
    assert client.post('/api/notifications/read-all', headers=u1['h']).status_code == 200

    # 3. Admin: delete permanente reasigna assigned_by y preserva permisos de bóveda de terceros; root admin protegido
    temp_granter = make_user(role='lider')
    emp_id = client.post('/api/it-vault/empresas', json={'nombre': 'Emp Perm Preserve'}, headers=admin['h']).json['id']
    cred_id = client.post('/api/it-vault/credentials', json={
        'empresa_id': emp_id,
        'plataforma': 'Router',
        'usuario_login': 'radmin',
        'password_secret': 'Router#1',
        'permissions': [{'user_id': u2['user']['id'], 'can_view': True, 'can_edit': False}],
    }, headers=temp_granter['h']).json['id']

    assert client.delete(f"/api/admin/users/{temp_granter['user']['id']}?permanent=true", headers=admin['h']).status_code == 200
    creds_u2 = client.get('/api/it-vault/credentials', headers=u2['h']).json
    assert any(c['id'] == cred_id and c['can_view'] for c in creds_u2)
    assert client.put('/api/admin/users/1', json={'is_active': 0}, headers=admin['h']).status_code == 400
    assert client.put('/api/admin/users/1', json={'role': 'analista'}, headers=admin['h']).status_code == 400

    # 4. Sanitización nh3 de a[href="data:..."] + MCP key sanitization + Pass-the-Hash
    r_xss = client.post('/api/actividades', json={
        'fecha': '2026-11-30',
        'user_id': u1['user']['id'],
        'colaborador': u1['user']['full_name'],
        'hora_inicio': '15:00',
        'duracion_min': 15,
        'tipo_trabajo': 'Seguridad',
        'descripcion': '<p>Link <a href="data:text/html,<script>alert(1)</script>">click</a></p>',
        'estado': 'completada',
    }, headers=u1['h'])
    assert r_xss.status_code in (200, 201)
    assert 'data:text/html' not in r_xss.json['actividad']['descripcion']

    cfg = client.get('/api/admin/mcp/config', headers=admin['h']).json
    mcp_key = cfg['api_key']
    client.post('/api/admin/mcp/config', json={'enabled': True, 'access_mode': 'read_write'}, headers=admin['h'])
    try:
        r_mcp_xss = client.post('/api/mcp/query', json={
            'tool': 'crear_nota',
            'arguments': {
                'titulo': 'MCP Sanitized Note',
                'contenido': '<p>Texto <script>alert(9)</script><img src="data:image/svg+xml,<svg/>"></p>',
                'visibilidad': 'equipo',
            },
        }, headers={'X-MCP-API-Key': mcp_key})
        assert r_mcp_xss.status_code == 200
        new_nid = r_mcp_xss.json['result']['nota_id']
        saved_nota = client.get(f'/api/notas/{new_nid}', headers=admin['h']).json
        assert '<script>' not in saved_nota['contenido']
        assert 'data:image/svg+xml' not in saved_nota['contenido']
    finally:
        client.post('/api/admin/mcp/config', json={'enabled': True, 'access_mode': 'read_only'}, headers=admin['h'])

    # Pass-the-Hash rechazado
    conn = get_db()
    row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (u1['user']['id'],)).fetchone()
    r_pth = client.post('/api/auth/login', json={'username': u1['username'], 'password': row['password_hash']})
    assert r_pth.status_code == 401
