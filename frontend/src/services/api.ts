import { Bitacora, User, EstadoActividad, Team, DashboardStats, Actividad, Evidencia, SystemSettings, ActividadPapelera, LiveFeedActividad, Sugerencia, ActividadReferencia, SystemNotification, QuickLink, ItEmpresa, ItMarca, ItCredential, ItCredentialPermission, ItPlatformUser, ItPlataforma, ItCargo, UserDelegation, RevisionDecision, RevisionResult, Nota, ChecklistItemNota, TipoNota, VisibilidadNota, ColorAcentoNota } from '../types';
import { safeSetItem, safeParseJson } from '../utils/safeStorage';

const API_BASE = '/api';
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
let clientesSugerenciasCache: { items: string[]; expiresAt: number } | null = null;

// ================= SESIÓN / AUTENTICACIÓN =================
// Todas las llamadas a la API viajan con el token de sesión firmado por el servidor.
// Si el servidor responde 401 (token ausente, expirado o contraseña cambiada) se emite
// el evento global `auth:expired` para que la app pida iniciar sesión de nuevo,
// conservando los borradores locales.
const TOKEN_KEY = 'auth_token';

export const getAuthToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

export const setAuthToken = (token: string | null) => {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* almacenamiento no disponible */
  }
};

let authExpiredNotified = false;

// Token de desbloqueo de la bóveda: solo en memoria (nunca en localStorage), expira en el servidor.
let vaultToken: string | null = null;
let vaultTokenExpiresAt = 0;

export const getVaultToken = (): string | null => {
  if (vaultToken && Date.now() < vaultTokenExpiresAt) return vaultToken;
  vaultToken = null;
  return null;
};

export const clearVaultToken = () => {
  vaultToken = null;
  vaultTokenExpiresAt = 0;
};

const authFetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(init.headers || {});
  const token = getAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const vt = getVaultToken();
  if (vt && (input.includes('/it-vault') || input.includes('/quick-links')) && !headers.has('X-Vault-Token')) {
    headers.set('X-Vault-Token', vt);
  }
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let signal = init.signal;
  if (!signal && typeof AbortController !== 'undefined') {
    const controller = new AbortController();
    timeoutId = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);
    signal = controller.signal;
  }
  let res: Response;
  try {
    res = await fetch(input, { ...init, headers, signal });
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
  if (res.status === 401 && !input.includes('/auth/login')) {
    if (!authExpiredNotified) {
      authExpiredNotified = true;
      setTimeout(() => { authExpiredNotified = false; }, 3000);
      window.dispatchEvent(new CustomEvent('auth:expired'));
    }
  } else if (res.status === 403) {
    // Contraseña temporal o por defecto: el servidor solo permite lectura hasta cambiarla
    res.clone().json().then((body) => {
      if (body?.code === 'password_change_required') {
        window.dispatchEvent(new CustomEvent('auth:password-change-required'));
      }
    }).catch(() => {});
  }
  return res;
};

export const api = {
  // ================= EVIDENCIAS =================
  async uploadFile(file: File): Promise<Evidencia> {
    const formData = new FormData();
    formData.append('file', file);
    const res = await authFetch(`${API_BASE}/upload`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al subir archivo' }));
      throw new Error(err.error || 'Error al subir archivo');
    }
    const data = await res.json();
    return {
      id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
      nombre: data.nombre,
      url: data.url,
      tipo: data.tipo,
      tamano: data.tamano,
      created_at: new Date().toISOString(),
    };
  },

  async uploadBase64(base64: string, nombre?: string): Promise<Evidencia> {
    const res = await authFetch(`${API_BASE}/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64, nombre }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al subir captura' }));
      throw new Error(err.error || 'Error al subir captura');
    }
    const data = await res.json();
    return {
      id: `ev-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
      nombre: data.nombre,
      url: data.url,
      tipo: data.tipo,
      tamano: data.tamano,
      created_at: new Date().toISOString(),
    };
  },
  // ================= AUTH =================
  async login(username: string, password: string):Promise<{ user: User; token: string }> {
    const res = await authFetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error en la autenticación' }));
      throw new Error(err.error || 'Credenciales inválidas');
    }
    const data = await res.json();
    if (data?.token) setAuthToken(data.token);
    return data;
  },

  logout() {
    setAuthToken(null);
    clearVaultToken();
  },

  // ================= USERS =================
  async getUsers(): Promise<User[]> {
    try {
      const res = await authFetch(`${API_BASE}/users`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          localStorage.setItem('cached_users', JSON.stringify(data));
        }
        return data;
      }
    } catch (e) {
      console.warn('API users error, using fallback', e);
    }
    const cached = localStorage.getItem('cached_users');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch {}
    }
    // Sin conexión ni caché: lista vacía (nunca usuarios ficticios que podrían recibir asignaciones)
    return [];
  },

  async getAllAdminUsers(): Promise<User[]> {
    try {
      const res = await authFetch(`${API_BASE}/admin/users`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          localStorage.setItem('cached_admin_users', JSON.stringify(data));
        }
        return data;
      }
    } catch (e) {
      console.warn('API getAllAdminUsers error:', e);
    }
    const cached = localStorage.getItem('cached_admin_users');
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch {}
    }
    try {
      return await this.getUsers();
    } catch {}
    return [];
  },

  async createUser(userData: Partial<User> & { password?: string }): Promise<any> {
    const res = await authFetch(`${API_BASE}/admin/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al crear usuario' }));
      throw new Error(err.error || 'Error al crear usuario');
    }
    return await res.json();
  },

  async updateUser(userId: number, userData: Partial<User> & { password?: string }): Promise<any> {
    const res = await authFetch(`${API_BASE}/admin/users/${userId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar usuario' }));
      throw new Error(err.error || 'Error al actualizar usuario');
    }
    return await res.json();
  },

  async deleteUser(userId: number, permanent = false): Promise<any> {
    const res = await authFetch(`${API_BASE}/admin/users/${userId}${permanent ? '?permanent=true' : ''}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar o desactivar usuario' }));
      throw new Error(err.error || 'Error al eliminar usuario');
    }
    return await res.json();
  },

  async changePassword(data: { user_id: number; current_password?: string; new_password: string }): Promise<any> {
    const res = await authFetch(`${API_BASE}/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al cambiar contraseña' }));
      throw new Error(err.error || 'Error al cambiar contraseña');
    }
    const result = await res.json();
    if (result?.token) setAuthToken(result.token);
    return result;
  },

  async updateProfile(data: {
    user_id: number;
    full_name: string;
    email?: string;
    phone?: string;
    current_password?: string;
    new_password?: string;
  }): Promise<{ success: boolean; message: string; user: User; token?: string }> {
    const res = await authFetch(`${API_BASE}/auth/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar perfil' }));
      throw new Error(err.error || 'Error al actualizar perfil');
    }
    const result = await res.json();
    // Cambiar la contraseña invalida el token anterior: el servidor entrega uno nuevo
    if (result?.token) setAuthToken(result.token);
    return result;
  },

  // ================= TEAMS =================
  async getTeams(): Promise<Team[]> {
    try {
      const res = await authFetch(`${API_BASE}/admin/teams`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          localStorage.setItem('cached_teams', JSON.stringify(data));
        }
        return data;
      }
    } catch (e) {
      console.warn('API getTeams error:', e);
    }
    const cached = localStorage.getItem('cached_teams');
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch {}
    }
    return [];
  },

  async createTeam(teamData: { nombre: string; descripcion?: string; lider_id?: number | null; member_ids?: number[] }): Promise<any> {
    const res = await authFetch(`${API_BASE}/admin/teams`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(teamData),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al crear equipo' }));
      throw new Error(err.error || 'Error al crear equipo');
    }
    return await res.json();
  },

  async updateTeam(teamId: number, teamData: Partial<Team> & { member_ids?: number[] }): Promise<any> {
    const res = await authFetch(`${API_BASE}/admin/teams/${teamId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(teamData),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar equipo' }));
      throw new Error(err.error || 'Error al actualizar equipo');
    }
    return await res.json();
  },

  async deleteTeam(teamId: number): Promise<any> {
    const res = await authFetch(`${API_BASE}/admin/teams/${teamId}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar equipo' }));
      throw new Error(err.error || 'Error al eliminar equipo');
    }
    return true;
  },

  // ================= BITACORAS =================
  async getBitacoras(fecha?: string, colaborador?: string, team_id?: number, requesting_user_id?: number, user_id?: number): Promise<Bitacora[]> {
    try {
      const params = new URLSearchParams();
      if (fecha) params.append('fecha', fecha);
      if (colaborador) params.append('colaborador', colaborador);
      if (team_id) params.append('team_id', String(team_id));
      if (requesting_user_id) params.append('requesting_user_id', String(requesting_user_id));
      if (user_id) params.append('user_id', String(user_id));
      const res = await authFetch(`${API_BASE}/bitacoras?${params.toString()}`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('API bitacoras fetch error', e);
    }
    const localList = safeParseJson<Bitacora[]>(localStorage.getItem('bitacoras_history'), []);
    return localList.filter((b) => {
      if (fecha && b.fecha !== fecha) return false;
      if (user_id && b.user_id && b.user_id !== user_id) return false;
      return true;
    });
  },

  async getBitacorasPaginated(opts?: {
    fecha?: string;
    colaborador?: string;
    teamId?: number;
    requestingUserId?: number;
    userId?: number;
    limit?: number;
    offset?: number;
    summary?: boolean;
  }): Promise<{ items: Bitacora[]; total: number; hasMore: boolean }> {
    try {
      const params = new URLSearchParams();
      if (opts?.fecha) params.append('fecha', opts.fecha);
      if (opts?.colaborador) params.append('colaborador', opts.colaborador);
      if (opts?.teamId) params.append('team_id', String(opts.teamId));
      if (opts?.requestingUserId) params.append('requesting_user_id', String(opts.requestingUserId));
      if (opts?.userId) params.append('user_id', String(opts.userId));
      if (opts?.limit !== undefined) params.append('limit', String(opts.limit));
      if (opts?.offset !== undefined) params.append('offset', String(opts.offset));
      if (opts?.summary) params.append('summary', '1');

      const res = await authFetch(`${API_BASE}/bitacoras?${params.toString()}`);
      if (res.ok) {
        const items: Bitacora[] = await res.json();
        const totalHeader = res.headers.get('X-Total-Count');
        const hasMoreHeader = res.headers.get('X-Has-More');
        const total = totalHeader !== null ? Number(totalHeader) || items.length : items.length;
        const hasMore = hasMoreHeader === '1';
        return { items, total, hasMore };
      }
    } catch (e) {
      console.warn('API getBitacorasPaginated error', e);
    }
    const localList = safeParseJson<Bitacora[]>(localStorage.getItem('bitacoras_history'), []);
    const fallback = localList.filter((b) => {
      if (opts?.fecha && b.fecha !== opts.fecha) return false;
      if (opts?.userId && b.user_id && b.user_id !== opts.userId) return false;
      return true;
    });
    return { items: fallback, total: fallback.length, hasMore: false };
  },

  async getBitacoraById(id: number): Promise<Bitacora> {
    const res = await authFetch(`${API_BASE}/bitacoras/${id}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'No se pudo cargar el detalle de la bitácora' }));
      throw new Error(err.error || 'No se pudo cargar el detalle de la bitácora');
    }
    return await res.json();
  },

  async updateBitacoraHeader(
    payload: {
      id?: number;
      fecha?: string;
      user_id?: number;
      colaborador?: string;
      hora_inicio?: string;
      area?: string;
      pendientes?: string;
      necesita_apoyo?: 'Si' | 'No' | string;
      apoyo_detalle?: string;
      prioridad_siguiente?: string;
      resumen_texto?: string;
      estado?: string;
    }
  ): Promise<{ success: boolean; bitacora_id: number; updated_fields: string[] }> {
    const endpoint = payload.id ? `${API_BASE}/bitacoras/${payload.id}/header` : `${API_BASE}/bitacoras/header`;
    const res = await authFetch(endpoint, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err: any = new Error(body?.error || 'Error al actualizar cabecera de la bitácora');
      err.status = res.status;
      throw err;
    }
    return body;
  },

  async saveBitacora(
    bitacora: Bitacora,
    requesting_user_id?: number,
    opts?: { mode?: 'replace' | 'merge'; deletedIds?: Array<number | string> }
  ): Promise<{ bitacora: Bitacora; message: string; conflicts?: number; closed_lineage_ids?: number[] }> {
    // 1. Respaldo preventivo inmediato en cliente ante cualquier falla de red o corte
    this.saveToLocalStorage(bitacora);
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);
    
    try {
      const payload: any = requesting_user_id ? { ...bitacora, requesting_user_id } : { ...bitacora };
      if (opts?.mode) payload.sync_mode = opts.mode;
      if (opts?.deletedIds && opts.deletedIds.length > 0) payload.deleted_ids = opts.deletedIds;
      const res = await authFetch(`${API_BASE}/bitacoras`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      
      if (res.ok) {
        const data = await res.json();
        this.saveToLocalStorage(data.bitacora);
        return data;
      } else {
        const errJson = await res.json().catch(() => ({}));
        const errMsg = errJson.error || `Error ${res.status} al guardar en el servidor`;
        console.warn('API error saving bitacora:', errMsg);
        throw new Error(errMsg);
      }
    } catch (e: any) {
      clearTimeout(timeoutId);
      console.warn('Error saving to server, data preserved locally', e);
      if (e.name === 'AbortError') {
        throw new Error('El servidor tardó en responder. Tu bitácora ha sido respaldada localmente en tu equipo y se sincronizará automáticamente.');
      }
      throw e;
    }
  },

  async createActividadAtomica(
    payload: Partial<Actividad> & {
      bitacora_id?: number;
      fecha: string;
      user_id?: number;
      colaborador?: string;
      area?: string;
      hora_inicio_jornada?: string;
      requesting_user_id?: number;
    }
  ): Promise<{
    success: boolean;
    bitacora_id: number;
    actividad: Actividad;
    bitacora_actividades: Actividad[];
    tiempo_total_min: number;
    closed_lineage_ids: number[];
  }> {
    const res = await authFetch(`${API_BASE}/actividades`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err: any = new Error(body?.error || 'Error al registrar la actividad');
      err.status = res.status;
      throw err;
    }
    return body;
  },

  async updateActividadEstado(
    actId: number | string,
    nuevoEstado: EstadoActividad
  ): Promise<{
    ok: boolean;
    closed_lineage_ids?: number[];
    bitacora_actividades?: Actividad[];
    tiempo_total_min?: number;
  }> {
    if (typeof actId === 'number') {
      const res = await authFetch(`${API_BASE}/actividades/${actId}/estado`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado: nuevoEstado }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(body?.error || 'No se pudo actualizar el estado de la tarea');
        err.status = res.status;
        throw err;
      }
      return {
        ok: true,
        closed_lineage_ids: body?.closed_lineage_ids || [],
        bitacora_actividades: body?.bitacora_actividades,
        tiempo_total_min: body?.tiempo_total_min,
      };
    }
    return { ok: true, closed_lineage_ids: [] };
  },

  /** Decisión del líder/admin sobre una tarea "En revisión". Devuelve los datos de la revisión o un error legible. */
  async revisarActividad(
    actId: number,
    decision: RevisionDecision,
    comentario: string,
  ): Promise<{ ok: true; data: RevisionResult } | { ok: false; status: number; error: string }> {
    try {
      const res = await authFetch(`${API_BASE}/actividades/${actId}/revision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, comentario }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, data: body as RevisionResult };
      return { ok: false, status: res.status, error: body?.error || 'No se pudo registrar la revisión' };
    } catch (e) {
      console.warn('API revision error', e);
      return { ok: false, status: 0, error: 'Sin conexión con el servidor' };
    }
  },

  async updateActividadDetalle(
    actId: number | string,
    actData: Partial<Actividad>
  ): Promise<{
    ok: boolean;
    actividad?: Actividad;
    bitacora_actividades?: Actividad[];
    tiempo_total_min?: number;
    closed_lineage_ids?: number[];
  }> {
    if (typeof actId === 'number') {
      const res = await authFetch(`${API_BASE}/actividades/${actId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(actData),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(body?.error || 'Error al guardar el detalle de la actividad');
        err.status = res.status;
        throw err;
      }
      return {
        ok: true,
        actividad: body?.actividad,
        bitacora_actividades: body?.bitacora_actividades,
        tiempo_total_min: body?.tiempo_total_min,
        closed_lineage_ids: body?.closed_lineage_ids || [],
      };
    }
    return { ok: true };
  },

  async getActividadesPendientes(colaborador?: string, userId?: number): Promise<Actividad[]> {
    try {
      const params = new URLSearchParams();
      if (colaborador) params.append('colaborador', colaborador);
      if (userId) params.append('user_id', String(userId));
      const res = await authFetch(`${API_BASE}/actividades/pendientes?${params.toString()}`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('API get actividades pendientes error', e);
    }
    return [];
  },

  async getStagnantActividades(userId?: number): Promise<{ success: boolean; stagnant_count: number; notified_count: number; items: Actividad[] }> {
    try {
      const q = userId ? `?user_id=${userId}` : '';
      const res = await authFetch(`${API_BASE}/actividades/stagnant${q}`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('API get stagnant actividades error', e);
    }
    return { success: false, stagnant_count: 0, notified_count: 0, items: [] };
  },

  async importarActividadesPendientes(
    colaborador: string,
    userId?: number,
    targetFecha?: string
  ): Promise<{ success: boolean; count: number; pendientes: Actividad[]; actividades: Actividad[] }> {
    const res = await authFetch(`${API_BASE}/actividades/importar-pendientes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        colaborador,
        user_id: userId,
        target_fecha: targetFecha || new Date().toISOString().slice(0, 10),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al importar actividades pendientes' }));
      throw new Error(err.error || 'Error al importar actividades');
    }
    const data = await res.json();
    const list = data.pendientes || data.actividades || [];
    return {
      success: true,
      count: data.count ?? list.length,
      pendientes: list,
      actividades: list,
    };
  },

  async triggerRollover(targetFecha?: string): Promise<any> {
    const res = await authFetch(`${API_BASE}/cron/rollover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_fecha: targetFecha }),
    });
    if (!res.ok) throw new Error('Error al ejecutar rollover nocturno');
    return await res.json();
  },

  async deleteBitacora(id: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/bitacoras/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'No se pudo eliminar la bitácora' }));
      throw new Error(err.error || 'No se pudo eliminar la bitácora');
    }
    return true;
  },

  // ================= DASHBOARD =================
  async getDashboardStats(
    teamId?: number,
    fecha?: string,
    requestingUserId?: number,
    userId?: number,
    fechaDesde?: string,
    fechaHasta?: string
  ): Promise<DashboardStats> {
    const params = new URLSearchParams();
    if (teamId) params.append('team_id', String(teamId));
    if (fecha) params.append('fecha', fecha);
    if (fechaDesde) params.append('fecha_desde', fechaDesde);
    if (fechaHasta) params.append('fecha_hasta', fechaHasta);
    if (requestingUserId) params.append('requesting_user_id', String(requestingUserId));
    if (userId) params.append('user_id', String(userId));
    const res = await authFetch(`${API_BASE}/dashboard/stats?${params.toString()}`);
    if (!res.ok) throw new Error('Error al cargar estadísticas del dashboard');
    return await res.json();
  },

  // ================= SYSTEM SETTINGS =================
  async getSettings(): Promise<SystemSettings> {
    try {
      const res = await authFetch(`${API_BASE}/settings`);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('API settings error', e);
    }
    return {
      hora_inicio_default: '08:30',
      system_title: 'Bitácora Diaria de Actividades | Marketing Alterno Perú',
      logo_url: '',
      favicon_url: '',
      login_bg_url: '',
      login_bg_type: 'gradient',
      login_heading: 'Bitácora Oficial',
      login_subheading: 'Marketing Alterno Perú',
    };
  },

  async updateSettings(settings: Partial<SystemSettings>): Promise<SystemSettings> {
    const res = await authFetch(`${API_BASE}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    if (!res.ok) throw new Error('Error al guardar configuración');
    return await res.json();
  },

  async cleanProductionData(): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/admin/clean-production-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al purgar datos' }));
      throw new Error(err.error || 'Error al purgar datos');
    }
    return await res.json();
  },

  async seedDemoData(): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/admin/seed-demo-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al cargar datos demo' }));
      throw new Error(err.error || 'Error al cargar datos demo');
    }
    return await res.json();
  },

  // ================= PAPELERA DE RECICLAJE (RETENCIÓN 15 DÍAS) =================
  async getPapelera(userId?: number, requestingUserId?: number): Promise<{ items: ActividadPapelera[]; total: number }> {
    const params = new URLSearchParams();
    if (userId) params.append('user_id', userId.toString());
    if (requestingUserId) params.append('requesting_user_id', requestingUserId.toString());
    const res = await authFetch(`${API_BASE}/papelera?${params.toString()}`);
    if (!res.ok) throw new Error('Error al cargar la papelera');
    return await res.json();
  },

  async restaurarActividad(
    actId: number | string,
    targetData?: { target_bitacora_id?: number; target_fecha?: string; target_user_id?: number }
  ): Promise<{ success: boolean; message: string; actividad: Actividad; bitacora_id: number; bitacora_fecha?: string }> {
    const res = await authFetch(`${API_BASE}/papelera/restaurar/${actId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(targetData || {}),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al restaurar actividad' }));
      throw new Error(err.error || 'Error al restaurar actividad');
    }
    return await res.json();
  },

  async eliminarDefinitivoActividad(actId: number | string): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/papelera/eliminar/${actId}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar actividad definitivamente' }));
      throw new Error(err.error || 'Error al eliminar actividad definitivamente');
    }
    return await res.json();
  },

  async vaciarPapelera(userId?: number, role?: string): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/papelera/vaciar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, role }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al vaciar papelera' }));
      throw new Error(err.error || 'Error al vaciar papelera');
    }
    return await res.json();
  },

  async softDeleteActividad(actId: number | string): Promise<{
    success: boolean;
    message: string;
    bitacora_actividades?: Actividad[];
    tiempo_total_min?: number;
  }> {
    const res = await authFetch(`${API_BASE}/actividades/${actId}/eliminar`, {
      method: 'POST',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al mover a papelera' }));
      throw new Error(err.error || 'Error al mover a papelera');
    }
    return await res.json();
  },

  // ================= FEED DE EQUIPO EN VIVO =================
  async getEquipoActividadesEnVivo(fecha?: string, requestingUserId?: number, teamId?: number | string): Promise<{ success: boolean; fecha: string; total: number; actividades: LiveFeedActividad[] }> {
    const params = new URLSearchParams();
    if (fecha) params.append('fecha', fecha);
    if (requestingUserId) params.append('requesting_user_id', requestingUserId.toString());
    if (teamId && teamId !== 'all') params.append('team_id', teamId.toString());
    const res = await authFetch(`${API_BASE}/equipo/actividades-en-vivo?${params.toString()}`);
    if (!res.ok) throw new Error('Error al cargar feed de actividades en vivo');
    return await res.json();
  },

  // ================= ACTIVIDADES REFERENCIAS / VÍNCULOS =================
  async getActividadesReferencias(userId?: number, colaborador?: string, q?: string): Promise<ActividadReferencia[]> {
    const params = new URLSearchParams();
    if (userId) params.append('user_id', userId.toString());
    if (colaborador) params.append('colaborador', colaborador);
    if (q) params.append('q', q);
    const res = await authFetch(`${API_BASE}/actividades/referencias?${params.toString()}`);
    if (!res.ok) throw new Error('Error al buscar referencias de actividades');
    return await res.json();
  },

  async getActividadById(id: number): Promise<Actividad & { bitacora_fecha?: string; colaborador?: string }> {
    const res = await authFetch(`${API_BASE}/actividades/${id}`);
    if (!res.ok) throw new Error(`Error al obtener actividad #${id}`);
    return await res.json();
  },

  // ================= BUZÓN DE SUGERENCIAS =================
  async getSugerencias(params?: {
    categoria?: string;
    estado?: string;
    user_id?: number;
    requesting_user_id?: number;
    mine?: boolean;
    sort?: 'reciente' | 'popular';
  }): Promise<Sugerencia[]> {
    const searchParams = new URLSearchParams();
    if (params?.categoria) searchParams.append('categoria', params.categoria);
    if (params?.estado) searchParams.append('estado', params.estado);
    if (params?.user_id) searchParams.append('user_id', params.user_id.toString());
    if (params?.requesting_user_id) searchParams.append('requesting_user_id', params.requesting_user_id.toString());
    if (params?.mine) searchParams.append('mine', 'true');
    if (params?.sort) searchParams.append('sort', params.sort);

    const res = await authFetch(`${API_BASE}/sugerencias?${searchParams.toString()}`);
    if (!res.ok) throw new Error('Error al cargar buzón de sugerencias');
    return await res.json();
  },

  async createSugerencia(data: {
    user_id?: number;
    colaborador?: string;
    es_anonimo?: boolean;
    categoria?: string;
    titulo: string;
    descripcion: string;
    impacto?: string;
    evidencias?: Evidencia[];
  }): Promise<{ message: string; sugerencia: Sugerencia }> {
    const res = await authFetch(`${API_BASE}/sugerencias`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al enviar sugerencia' }));
      throw new Error(err.error || 'Error al enviar sugerencia');
    }
    return await res.json();
  },

  async votarSugerencia(sugId: number, userId: number): Promise<{ success: boolean; message: string; voted: boolean; votos: number }> {
    const res = await authFetch(`${API_BASE}/sugerencias/${sugId}/votar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al votar' }));
      throw new Error(err.error || 'Error al votar');
    }
    return await res.json();
  },

  async updateSugerenciaStatus(sugId: number, data: {
    estado: string;
    respuesta_admin?: string;
    respondido_por?: string;
  }): Promise<{ success: boolean; message: string; sugerencia: Sugerencia }> {
    const res = await authFetch(`${API_BASE}/sugerencias/${sugId}/status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar sugerencia' }));
      throw new Error(err.error || 'Error al actualizar sugerencia');
    }
    return await res.json();
  },

  async deleteSugerencia(sugId: number, userId: number, role?: string): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/sugerencias/${sugId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, role }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar sugerencia' }));
      throw new Error(err.error || 'Error al eliminar sugerencia');
    }
    return await res.json();
  },

  // ================= NOTIFICACIONES =================
  async getNotifications(userId: number): Promise<SystemNotification[]> {
    try {
      const res = await authFetch(`${API_BASE}/notifications?user_id=${userId}`);
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn('API notifications fetch error', e);
    }
    return [];
  },

  async markNotificationRead(notifId: number | string): Promise<boolean> {
    try {
      const res = await authFetch(`${API_BASE}/notifications/${notifId}/read`, { method: 'PATCH' });
      return res.ok;
    } catch {
      return false;
    }
  },

  async markAllNotificationsRead(userId: number): Promise<boolean> {
    try {
      const res = await authFetch(`${API_BASE}/notifications/read-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async clearNotifications(userId: number): Promise<boolean> {
    try {
      const res = await authFetch(`${API_BASE}/notifications?user_id=${userId}`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  },

  // ================= ACCESOS DIRECTOS (QUICK LINKS) =================
  async getQuickLinks(params?: { user_id?: number; categoria?: string; search?: string }): Promise<QuickLink[]> {
    const q = new URLSearchParams();
    if (params?.user_id) q.set('user_id', String(params.user_id));
    if (params?.categoria) q.set('categoria', params.categoria);
    if (params?.search) q.set('search', params.search);
    const res = await authFetch(`${API_BASE}/quick-links?${q.toString()}`);
    if (!res.ok) throw new Error('Error al obtener accesos directos');
    return res.json();
  },

  async createQuickLink(link: Partial<QuickLink>): Promise<QuickLink> {
    const res = await authFetch(`${API_BASE}/quick-links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(link),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al crear acceso directo' }));
      throw new Error(err.error || 'Error al crear acceso directo');
    }
    return res.json();
  },

  async updateQuickLink(id: number, link: Partial<QuickLink> & { user_id?: number }): Promise<QuickLink> {
    const res = await authFetch(`${API_BASE}/quick-links/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(link),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar acceso directo' }));
      throw new Error(err.error || 'Error al actualizar acceso directo');
    }
    return res.json();
  },

  async deleteQuickLink(id: number, userId?: number): Promise<boolean> {
    const q = userId ? `?user_id=${userId}` : '';
    const res = await authFetch(`${API_BASE}/quick-links/${id}${q}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar acceso directo' }));
      throw new Error(err.error || 'Error al eliminar acceso directo');
    }
    return true;
  },

  // ================= BÓVEDA IT (MULTI-EMPRESA / CREDENCIALES) =================
  async getItEmpresas(): Promise<ItEmpresa[]> {
    const res = await authFetch(`${API_BASE}/it-vault/empresas`);
    if (!res.ok) throw new Error('Error al obtener empresas');
    return res.json();
  },

  async createItEmpresa(empresa: { nombre: string; color?: string }): Promise<ItEmpresa> {
    const res = await authFetch(`${API_BASE}/it-vault/empresas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(empresa),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al crear empresa' }));
      throw new Error(err.error || 'Error al crear empresa');
    }
    return res.json();
  },

  async createItMarca(marca: { empresa_id: number; nombre: string }): Promise<ItMarca> {
    const res = await authFetch(`${API_BASE}/it-vault/marcas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(marca),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al crear marca' }));
      throw new Error(err.error || 'Error al crear marca');
    }
    return res.json();
  },

  async getItCredentials(params?: { user_id?: number; empresa_id?: number; marca_id?: number; tipo_servicio?: string; search?: string }): Promise<ItCredential[]> {
    const q = new URLSearchParams();
    if (params?.user_id) q.set('user_id', String(params.user_id));
    if (params?.empresa_id) q.set('empresa_id', String(params.empresa_id));
    if (params?.marca_id) q.set('marca_id', String(params.marca_id));
    if (params?.tipo_servicio) q.set('tipo_servicio', params.tipo_servicio);
    if (params?.search) q.set('search', params.search);
    const res = await authFetch(`${API_BASE}/it-vault/credentials?${q.toString()}`);
    if (!res.ok) throw new Error('Error al obtener credenciales de la bóveda');
    return res.json();
  },

  async createItCredential(cred: Partial<ItCredential> & { created_by: number; permissions?: any[] }): Promise<{ id: number; success: boolean }> {
    const res = await authFetch(`${API_BASE}/it-vault/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cred),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al registrar credencial' }));
      throw new Error(err.error || 'Error al registrar credencial');
    }
    return res.json();
  },

  async updateItCredential(id: number, cred: Partial<ItCredential> & { updated_by?: number }): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/credentials/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cred),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar credencial' }));
      throw new Error(err.error || 'Error al actualizar credencial');
    }
    return true;
  },

  async deleteItCredential(id: number, userId?: number): Promise<boolean> {
    const q = userId ? `?user_id=${userId}` : '';
    const res = await authFetch(`${API_BASE}/it-vault/credentials/${id}${q}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar credencial' }));
      throw new Error(err.error || 'Error al eliminar credencial');
    }
    return true;
  },

  async auditItCredential(id: number, userId: number, action: 'view_password' | 'copy_password'): Promise<boolean> {
    try {
      const res = await authFetch(`${API_BASE}/it-vault/credentials/${id}/audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, action }),
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async getItCredentialPermissions(credId: number): Promise<ItCredentialPermission[]> {
    const res = await authFetch(`${API_BASE}/it-vault/credentials/${credId}/permissions`);
    if (!res.ok) throw new Error('Error al obtener permisos de credencial');
    return res.json();
  },

  async updateItCredentialPermissions(credId: number, assignedBy: number, permissions: { user_id: number; can_view: boolean; can_edit: boolean }[]): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/credentials/${credId}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assigned_by: assignedBy, permissions }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar permisos' }));
      throw new Error(err.error || 'Error al actualizar permisos');
    }
    return true;
  },

  // ================= DIRECTORIO DE USUARIOS POR PLATAFORMA =================
  async getItPlatformUsers(params?: { empresa_id?: number; marca_id?: number; plataforma?: string; search?: string; estado?: string }): Promise<ItPlatformUser[]> {
    const q = new URLSearchParams();
    if (params?.empresa_id) q.set('empresa_id', String(params.empresa_id));
    if (params?.marca_id) q.set('marca_id', String(params.marca_id));
    if (params?.plataforma) q.set('plataforma', params.plataforma);
    if (params?.search) q.set('search', params.search);
    if (params?.estado) q.set('estado', params.estado);
    const res = await authFetch(`${API_BASE}/it-vault/platform-users?${q.toString()}`);
    if (!res.ok) throw new Error('Error al obtener directorio de usuarios');
    return res.json();
  },

  async createItPlatformUser(user: Partial<ItPlatformUser>): Promise<ItPlatformUser> {
    const res = await authFetch(`${API_BASE}/it-vault/platform-users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al registrar usuario en la plataforma' }));
      throw new Error(err.error || 'Error al registrar usuario en la plataforma');
    }
    return res.json();
  },

  async updateItPlatformUser(id: number, user: Partial<ItPlatformUser>): Promise<ItPlatformUser> {
    const res = await authFetch(`${API_BASE}/it-vault/platform-users/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar usuario' }));
      throw new Error(err.error || 'Error al actualizar usuario');
    }
    return res.json();
  },

  async resetItPlatformUserPassword(id: number, resetBy?: number, newPassword?: string): Promise<{ success: boolean; new_password: string; ultimo_reseteo: string; share_message: string }> {
    const res = await authFetch(`${API_BASE}/it-vault/platform-users/${id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset_by: resetBy, new_password: newPassword }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al resetear contraseña' }));
      throw new Error(err.error || 'Error al resetear contraseña');
    }
    return res.json();
  },

  async deleteItPlatformUser(id: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/platform-users/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar usuario' }));
      throw new Error(err.error || 'Error al eliminar usuario');
    }
    return true;
  },

  async downloadItPlatformUsersTemplate(): Promise<void> {
    const res = await authFetch(`${API_BASE}/it-vault/platform-users/template`);
    if (!res.ok) throw new Error('Error al descargar plantilla de cuentas');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Plantilla_Cuentas_Plataforma.xlsx';
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },

  async exportItPlatformUsers(params?: { empresa_id?: number; marca_id?: number; plataforma?: string; search?: string; estado?: string; include_passwords?: boolean }): Promise<void> {
    const q = new URLSearchParams();
    if (params?.empresa_id) q.set('empresa_id', String(params.empresa_id));
    if (params?.marca_id) q.set('marca_id', String(params.marca_id));
    if (params?.plataforma) q.set('plataforma', params.plataforma);
    if (params?.search) q.set('search', params.search);
    if (params?.estado) q.set('estado', params.estado);
    if (params?.include_passwords) q.set('include_passwords', '1');
    const res = await authFetch(`${API_BASE}/it-vault/platform-users/export?${q.toString()}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al exportar cuentas de usuarios' }));
      throw new Error(err.error || 'Error al exportar cuentas de usuarios');
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Cuentas_Plataformas_Export.xlsx';
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },

  async previewItPlatformUsersImport(file: File): Promise<{
    success: boolean;
    filename: string;
    total_filas: number;
    ready_count: number;
    update_count: number;
    invalid_count: number;
    rows: any[];
  }> {
    const formData = new FormData();
    formData.append('file', file);
    const res = await authFetch(`${API_BASE}/it-vault/platform-users/import/preview`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al previsualizar archivo' }));
      throw new Error(err.error || 'Error al previsualizar archivo');
    }
    return res.json();
  },

  async importItPlatformUsers(options: {
    file?: File;
    rows?: any[];
    modo?: 'crear_o_actualizar' | 'solo_nuevos';
    created_by?: number;
  }): Promise<{
    success: boolean;
    total_procesados: number;
    creados: number;
    actualizados: number;
    omitidos: number;
    errores: string[];
    mensaje: string;
  }> {
    let res: Response;
    if (options.rows && options.rows.length > 0) {
      res = await authFetch(`${API_BASE}/it-vault/platform-users/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: options.rows,
          modo: options.modo || 'crear_o_actualizar',
          created_by: options.created_by,
        }),
      });
    } else if (options.file) {
      const formData = new FormData();
      formData.append('file', options.file);
      formData.append('modo', options.modo || 'crear_o_actualizar');
      if (options.created_by) formData.append('created_by', String(options.created_by));
      res = await authFetch(`${API_BASE}/it-vault/platform-users/import`, {
        method: 'POST',
        body: formData,
      });
    } else {
      throw new Error('Debe proporcionar un archivo o filas para importar');
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al importar cuentas' }));
      throw new Error(err.error || 'Error al importar cuentas');
    }
    return res.json();
  },

  async logPlatformUserAudit(platformUserId: number, action: string = 'view_password'): Promise<void> {
    await authFetch(`${API_BASE}/it-vault/platform-users/${platformUserId}/audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
  },

  // ================= GESTIÓN DE CATÁLOGOS TI =================
  async getItPlataformas(): Promise<ItPlataforma[]> {
    const res = await authFetch(`${API_BASE}/it-vault/plataformas`);
    if (!res.ok) throw new Error('Error al obtener plataformas');
    return res.json();
  },

  async createItPlataforma(p: { nombre: string; tipo_servicio?: string; color?: string }): Promise<ItPlataforma> {
    const res = await authFetch(`${API_BASE}/it-vault/plataformas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al registrar plataforma' }));
      throw new Error(err.error || 'Error al registrar plataforma');
    }
    return res.json();
  },

  async deleteItPlataforma(id: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/plataformas/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Error al eliminar plataforma');
    return true;
  },

  async getItCargos(): Promise<ItCargo[]> {
    const res = await authFetch(`${API_BASE}/it-vault/cargos`);
    if (!res.ok) throw new Error('Error al obtener cargos');
    return res.json();
  },

  async createItCargo(c: { nombre: string; area?: string }): Promise<ItCargo> {
    const res = await authFetch(`${API_BASE}/it-vault/cargos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(c),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al registrar cargo' }));
      throw new Error(err.error || 'Error al registrar cargo');
    }
    return res.json();
  },

  async deleteItCargo(id: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/cargos/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Error al eliminar cargo');
    return true;
  },

  async deleteItEmpresa(id: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/empresas/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Error al eliminar empresa');
    return true;
  },

  async deleteItMarca(id: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/it-vault/marcas/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Error al eliminar marca');
    return true;
  },

  // ================= SEGURIDAD DE BÓVEDA TI (PIN / DESBLOQUEO) =================
  async getVaultPinStatus(userId: number): Promise<{ has_pin: boolean }> {
    const res = await authFetch(`${API_BASE}/it-vault/pin-status?user_id=${userId}`);
    if (!res.ok) return { has_pin: false };
    return res.json();
  },

  async setVaultPin(userId: number, currentPassword: string, newPin: string): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/it-vault/set-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, current_password: currentPassword, new_pin: newPin }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al configurar PIN' }));
      throw new Error(err.error || 'Error al configurar PIN');
    }
    return res.json();
  },

  async verifyVaultUnlock(userId: number, creds: { password?: string; pin?: string }): Promise<{ success: boolean; expires_in: number; message: string; vault_token?: string }> {
    const res = await authFetch(`${API_BASE}/it-vault/verify-unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, ...creds }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Credenciales inválidas' }));
      throw new Error(err.error || 'Credenciales inválidas');
    }
    const data = await res.json();
    if (data?.vault_token) {
      vaultToken = data.vault_token;
      // Margen de 10 s para no enviar un token a punto de expirar
      vaultTokenExpiresAt = Date.now() + Math.max(0, (Number(data.expires_in) || 900) - 10) * 1000;
    }
    return data;
  },

  // ================= DELEGACIONES Y USUARIOS DE APOYO =================
  async getDelegations(): Promise<UserDelegation[]> {
    try {
      const res = await authFetch(`${API_BASE}/admin/delegations`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Error fetching delegations:', e);
    }
    return [];
  },

  async createDelegation(data: {
    delegate_user_id: number;
    target_user_id?: number;
    target_user_ids?: number[];
    motivo?: string;
    assigned_by: number;
  }): Promise<{ message: string; count?: number; id?: number }> {
    const res = await authFetch(`${API_BASE}/admin/delegations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al asignar usuario de apoyo' }));
      throw new Error(err.error || 'Error al asignar usuario de apoyo');
    }
    return await res.json();
  },

  async deleteDelegation(delegationId: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/admin/delegations/${delegationId}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al revocar apoyo' }));
      throw new Error(err.error || 'Error al revocar apoyo');
    }
    return true;
  },

  async deleteDelegationsByDelegate(delegateUserId: number): Promise<boolean> {
    const res = await authFetch(`${API_BASE}/admin/delegations/by-delegate/${delegateUserId}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al revocar asignaciones de apoyo' }));
      throw new Error(err.error || 'Error al revocar asignaciones de apoyo');
    }
    return true;
  },

  async getMyDelegatedTargets(userId: number): Promise<User[]> {
    try {
      const res = await authFetch(`${API_BASE}/delegations/my-targets?user_id=${userId}`);
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Error fetching delegated targets:', e);
    }
    return [];
  },

  async reportSupportError(data: {
    user_id?: number;
    user_name?: string;
    error_message: string;
    context?: string;
    screenshot_url?: string;
  }): Promise<{ success: boolean; message: string }> {
    const res = await authFetch(`${API_BASE}/support/report-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al enviar reporte' }));
      throw new Error(err.error || 'Error al enviar reporte');
    }
    return await res.json();
  },

  async downloadDatabaseBackup(): Promise<void> {
    const res = await authFetch(`${API_BASE}/admin/backup-db`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al generar el respaldo SQLite' }));
      throw new Error(err.error || 'Error al generar el respaldo SQLite');
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const today = new Date().toISOString().slice(0, 10);
    a.download = `bitacora_backup_${today}.db`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },

  async getClientesSugerencias(): Promise<string[]> {
    if (clientesSugerenciasCache && clientesSugerenciasCache.expiresAt > Date.now()) {
      return clientesSugerenciasCache.items;
    }
    try {
      const res = await authFetch(`${API_BASE}/clientes/sugerencias`);
      if (!res.ok) return clientesSugerenciasCache?.items || [];
      const data = await res.json();
      const items = Array.isArray(data?.clientes) ? data.clientes : [];
      clientesSugerenciasCache = { items, expiresAt: Date.now() + 60_000 };
      return items;
    } catch {
      return clientesSugerenciasCache?.items || [];
    }
  },

  async getMcpConfig(): Promise<{
    enabled: boolean;
    access_mode: 'read_only' | 'read_write';
    api_key: string;
    api_key_masked: string;
    server_name: string;
    protocol_version: string;
    tools: { name: string; description: string }[];
    resources: { uri: string; name: string; description: string }[];
    prompts: { name: string; description: string }[];
  }> {
    const res = await authFetch(`${API_BASE}/admin/mcp/config`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al cargar configuración MCP' }));
      throw new Error(err.error || 'Error al cargar configuración MCP');
    }
    return res.json();
  },

  async updateMcpConfig(payload: { enabled?: boolean; access_mode?: 'read_only' | 'read_write' }) {
    const res = await authFetch(`${API_BASE}/admin/mcp/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar configuración MCP' }));
      throw new Error(err.error || 'Error al actualizar configuración MCP');
    }
    return res.json();
  },

  async rotateMcpApiKey(): Promise<{ ok: boolean; api_key: string; api_key_masked: string; message: string }> {
    const res = await authFetch(`${API_BASE}/admin/mcp/rotate-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al regenerar API Key MCP' }));
      throw new Error(err.error || 'Error al regenerar API Key MCP');
    }
    return res.json();
  },

  async testMcpTool(tool: string, args: Record<string, any> = {}): Promise<any> {
    const res = await authFetch(`${API_BASE}/mcp/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool, arguments: args }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor MCP' }));
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Error al probar herramienta MCP');
    }
    return data.result;
  },

  // ================= NOTAS & CONTEXTO OPERATIVO =================
  async getNotas(params?: {
    q?: string;
    estado?: string;
    alcance?: 'todas' | 'mis' | 'compartidas' | 'equipo';
    tipo_nota?: string;
    cliente?: string;
    etiqueta?: string;
    fecha_desde?: string;
    fecha_hasta?: string;
    fecha_recordatorio?: string;
    actividad_id?: number;
    limit?: number;
    offset?: number;
  }): Promise<{ items: Nota[]; total: number; hasMore: boolean }> {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.estado) sp.set('estado', params.estado);
    if (params?.alcance) sp.set('alcance', params.alcance);
    if (params?.tipo_nota) sp.set('tipo_nota', params.tipo_nota);
    if (params?.cliente) sp.set('cliente', params.cliente);
    if (params?.etiqueta) sp.set('etiqueta', params.etiqueta);
    if (params?.fecha_desde) sp.set('fecha_desde', params.fecha_desde);
    if (params?.fecha_hasta) sp.set('fecha_hasta', params.fecha_hasta);
    if (params?.fecha_recordatorio) sp.set('fecha_recordatorio', params.fecha_recordatorio);
    if (params?.actividad_id) sp.set('actividad_id', String(params.actividad_id));
    if (params?.limit !== undefined) sp.set('limit', String(params.limit));
    if (params?.offset !== undefined) sp.set('offset', String(params.offset));
    const res = await authFetch(`${API_BASE}/notas${sp.toString() ? `?${sp.toString()}` : ''}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al cargar notas' }));
      throw new Error(err.error || 'Error al cargar notas');
    }
    const items: Nota[] = await res.json();
    const totalHdr = res.headers.get('X-Total-Count');
    const hasMoreHdr = res.headers.get('X-Has-More');
    return {
      items: Array.isArray(items) ? items : [],
      total: totalHdr !== null ? Number(totalHdr) : (Array.isArray(items) ? items.length : 0),
      hasMore: hasMoreHdr === '1',
    };
  },

  async getNotaById(notaId: number): Promise<Nota> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al cargar la nota' }));
      throw new Error(err.error || 'Error al cargar la nota');
    }
    return res.json();
  },

  async createNota(payload: Partial<Nota> & { actividad_ids?: number[]; tipo_relacion?: string }): Promise<{ success: boolean; nota: Nota }> {
    const res = await authFetch(`${API_BASE}/notas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al crear la nota' }));
      throw new Error(err.error || 'Error al crear la nota');
    }
    return res.json();
  },

  async updateNota(notaId: number, payload: Partial<Nota>): Promise<{ success: boolean; nota: Nota }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar la nota' }));
      throw new Error(err.error || 'Error al actualizar la nota');
    }
    return res.json();
  },

  async updateNotaChecklist(notaId: number, payload: { checklist_json?: ChecklistItemNota[]; item_id?: string; completado?: boolean; texto?: string }): Promise<{ success: boolean; nota: Nota }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}/checklist`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al actualizar checklist' }));
      throw new Error(err.error || 'Error al actualizar checklist');
    }
    return res.json();
  },

  async deleteNota(notaId: number, permanent = false): Promise<{ success: boolean }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}${permanent ? '?permanent=1' : ''}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al eliminar la nota' }));
      throw new Error(err.error || 'Error al eliminar la nota');
    }
    return res.json();
  },

  async restaurarNota(notaId: number): Promise<{ success: boolean; nota: Nota }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}/restaurar`, {
      method: 'POST',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al restaurar la nota' }));
      throw new Error(err.error || 'Error al restaurar la nota');
    }
    return res.json();
  },

  async vincularNotaActividad(notaId: number, payload: { actividad_id: number; tipo_relacion?: string; checklist_item_id?: string }): Promise<{ success: boolean; nota: Nota }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}/vinculos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al vincular actividad' }));
      throw new Error(err.error || 'Error al vincular actividad');
    }
    return res.json();
  },

  async desvincularNotaActividad(notaId: number, actividadId: number): Promise<{ success: boolean; nota: Nota }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}/vinculos/${actividadId}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al desvincular actividad' }));
      throw new Error(err.error || 'Error al desvincular actividad');
    }
    return res.json();
  },

  async convertirNotaEnActividad(
    notaId: number,
    payload: {
      fecha?: string;
      target_user_id?: number;
      checklist_item_id?: string;
      descripcion?: string;
      para_cliente?: string;
      tipo_trabajo?: string;
      estado?: EstadoActividad;
      hora_inicio?: string;
      hora_fin?: string;
      duracion_min?: number;
      comentarios?: string;
      evidencias?: Evidencia[];
    }
  ): Promise<{
    success: boolean;
    actividad: Actividad;
    nota: Nota;
    bitacora_id: number;
    bitacora_actividades: Actividad[];
    tiempo_total_min: number;
  }> {
    const res = await authFetch(`${API_BASE}/notas/${notaId}/convertir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al convertir nota en actividad' }));
      throw new Error(err.error || 'Error al convertir nota en actividad');
    }
    return res.json();
  },

  async convertirActividadANota(
    actId: number,
    payload: {
      titulo?: string;
      contenido?: string;
      tipo_nota?: TipoNota;
      visibilidad?: VisibilidadNota;
      shared_with?: number[];
      para_cliente?: string;
      etiquetas?: string[];
      color_acento?: ColorAcentoNota;
      is_pinned?: boolean;
      fecha_recordatorio?: string | null;
      accion_actividad?: 'auto' | 'retirar' | 'pausar';
    } = {}
  ): Promise<{
    success: boolean;
    accion_aplicada: 'retirada' | 'pausada';
    nota: Nota;
    actividad_id: number;
    bitacora_id: number;
    bitacora_actividades: Actividad[];
    tiempo_total_min: number;
  }> {
    const res = await authFetch(`${API_BASE}/actividades/${actId}/convertir-a-nota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Error al mover la actividad a Notas' }));
      throw new Error(err.error || 'Error al mover la actividad a Notas');
    }
    return res.json();
  },

  saveToLocalStorage(bitacora: Bitacora) {
    try {
      let list = safeParseJson<Bitacora[]>(localStorage.getItem('bitacoras_history'), []);
      list = list.filter((b) => !(b.fecha === bitacora.fecha && b.colaborador === bitacora.colaborador));
      list.unshift(bitacora);
      safeSetItem('bitacoras_history', JSON.stringify(list.slice(0, 50)));
    } catch (e) {
      console.error('LocalStorage error', e);
    }
  },
};
