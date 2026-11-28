/**
 * Sport Click Stats - Supabase Cloud Database Client
 * Hybrid Offline-First Sync Engine for Games, Checkpoints & Scorer Profiles
 */

const SUPABASE_STORAGE_KEYS = {
  URL: 'scs_supabase_url',
  ANON_KEY: 'scs_supabase_anon_key'
};

// Default preconfigured project credentials
const DEFAULT_SUPABASE_CONFIG = {
  url: 'https://tvdrmjndvevsfvtbtvtj.supabase.co',
  anonKey: 'sb_publishable_2pbr7J8Vuk0qXwXA2s9PmQ_e6lE7Hwt'
};

const SupabaseService = {
  client: null,

  getConfig() {
    return {
      url: localStorage.getItem(SUPABASE_STORAGE_KEYS.URL) || DEFAULT_SUPABASE_CONFIG.url,
      anonKey: localStorage.getItem(SUPABASE_STORAGE_KEYS.ANON_KEY) || DEFAULT_SUPABASE_CONFIG.anonKey
    };
  },

  saveConfig(url, anonKey) {
    localStorage.setItem(SUPABASE_STORAGE_KEYS.URL, url.trim());
    localStorage.setItem(SUPABASE_STORAGE_KEYS.ANON_KEY, anonKey.trim());
    return this.init();
  },

  isConfigured() {
    const { url, anonKey } = this.getConfig();
    return !!(url && anonKey && url.startsWith('http'));
  },

  init() {
    const { url, anonKey } = this.getConfig();
    if (!url || !anonKey || typeof window.supabase === 'undefined') {
      this.client = null;
      return false;
    }

    try {
      this.client = window.supabase.createClient(url, anonKey);
      return true;
    } catch (e) {
      console.warn('No se pudo inicializar cliente de Supabase:', e);
      this.client = null;
      return false;
    }
  },

  /**
   * Test current connection
   */
  async testConnection() {
    if (!this.init() || !this.client) {
      return { success: false, message: 'Supabase no está configurado o el SDK no está disponible.' };
    }

    try {
      const pingPromise = this.client
        .from('games')
        .select('id')
        .limit(1);

      const timeoutPromise = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Tiempo de espera agotado al conectar con Supabase (verifique URL y clave).')), 4000)
      );

      const { data, error } = await Promise.race([pingPromise, timeoutPromise]);

      if (error) {
        if (error.code === 'PGRST205' || (error.message && error.message.includes('schema cache'))) {
          return {
            success: false,
            needsSchema: true,
            message: 'Conectado a Supabase exitosamente, pero falta ejecutar el script en el SQL Editor (falta la tabla games).'
          };
        }
        return { success: false, message: error.message || 'Error consultando la base de datos en la nube.' };
      }

      return { success: true, message: '¡Conexión exitosa con Supabase PostgreSQL!' };
    } catch (e) {
      return { success: false, message: e.message || 'Error de red conectando con Supabase.' };
    }
  },

  /**
   * Save / Sync active game and its checkpoints to Supabase
   */
  async syncGame(gameState) {
    if (!this.isConfigured() || !this.client) {
      return false;
    }

    try {
      const payload = {
        id: gameState.id,
        updated_at: new Date().toISOString(),
        league_name: gameState.leagueName || 'Liga Oficial',
        venue: gameState.venue || 'Estadio Central',
        game_date: gameState.date || 'Hoy',
        visitor_name: gameState.visitor.name,
        home_name: gameState.home.name,
        visitor_score: gameState.visitor.score || 0,
        home_score: gameState.home.score || 0,
        inning: gameState.inning || 1,
        is_top_inning: gameState.isTopInning,
        status: gameState.isFinished ? 'Finalizado' : 'En progreso',
        game_state: gameState
      };

      const { error } = await this.client
        .from('games')
        .upsert(payload, { onConflict: 'id' });

      if (error) {
        console.warn('Error sincronizando juego en Supabase:', error);
        return false;
      }

      // Sync checkpoints if any
      if (gameState.checkpoints && gameState.checkpoints.length > 0) {
        const cpPayload = gameState.checkpoints.map(cp => ({
          id: cp.id,
          game_id: gameState.id,
          timestamp: cp.timestamp,
          inning_label: cp.inningLabel,
          score_text: cp.scoreText,
          outs: cp.outs || 0,
          note: cp.note || '',
          state_snapshot: cp
        }));

        await this.client
          .from('checkpoints')
          .upsert(cpPayload, { onConflict: 'id' });
      }

      return true;
    } catch (e) {
      console.warn('Excepción sincronizando juego en Supabase:', e);
      return false;
    }
  },

  /**
   * Fetch all games stored in cloud
   */
  async fetchCloudGames() {
    if (!this.isConfigured() || !this.client) {
      return null;
    }

    try {
      const { data, error } = await this.client
        .from('games')
        .select('*')
        .order('updated_at', { ascending: false });

      if (error) {
        console.warn('Error obteniendo juegos de Supabase:', error);
        return null;
      }

      return data.map(item => ({
        id: item.id,
        savedAt: item.updated_at,
        leagueName: item.league_name,
        visitor: {
          name: item.visitor_name,
          score: item.visitor_score
        },
        home: {
          name: item.home_name,
          score: item.home_score
        },
        inning: item.inning,
        isTopInning: item.is_top_inning,
        status: item.status,
        fullState: item.game_state
      }));
    } catch (e) {
      console.warn('Excepción obteniendo juegos de Supabase:', e);
      return null;
    }
  },

  /**
   * Delete game in cloud
   */
  async deleteCloudGame(gameId) {
    if (!this.isConfigured() || !this.client) return false;

    try {
      const { error } = await this.client
        .from('games')
        .delete()
        .eq('id', gameId);

      return !error;
    } catch (e) {
      console.warn('Error eliminando juego en Supabase:', e);
      return false;
    }
  },

  /**
   * Delete registered scorer in cloud
   */
  async deleteCloudScorer(userId, userEmail) {
    if (!this.isConfigured() || !this.client) return false;

    try {
      if (userId) {
        await this.client
          .from('scorer_profiles')
          .delete()
          .eq('id', userId);
      }
      if (userEmail) {
        await this.client
          .from('scorer_profiles')
          .delete()
          .eq('email', userEmail.toLowerCase().trim());
      }
      return true;
    } catch (e) {
      console.warn('Error eliminando anotador en Supabase:', e);
      return false;
    }
  },

  /**
   * Sync Scorer Profile, Password & Metrics
   */
  async syncProfile(user, metrics = {}) {
    if (!this.isConfigured() || !this.client) return false;

    try {
      const payload = {
        id: user.id || 'usr_' + Date.now(),
        name: user.name,
        email: (user.email || '').trim().toLowerCase(),
        password: (user.password || '').trim(),
        license: user.license || 'Licencia Registrada',
        role: user.role || 'Anotador Oficial',
        status: user.status || 'Activo',
        avatar_url: user.photo || user.avatar_url || '',
        games_scored: (metrics && metrics.gamesScored) || user.gamesScored || 0,
        innings_logged: (metrics && metrics.inningsLogged) || user.inningsLogged || 0,
        plays_processed: (metrics && metrics.playsProcessed) || user.playsProcessed || 0,
        updated_at: new Date().toISOString()
      };

      const { error } = await this.client
        .from('scorer_profiles')
        .upsert(payload, { onConflict: 'id' });

      if (error) {
        console.warn('Nota Supabase syncProfile:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('Error sincronizando perfil en Supabase:', e);
      return false;
    }
  },

  /**
   * Fetch all registered scorers from Supabase
   */
  async fetchCloudUsers() {
    if (!this.isConfigured() || !this.client) return null;

    try {
      const { data, error } = await this.client
        .from('scorer_profiles')
        .select('*');

      if (error || !data || data.length === 0) return null;

      return data.map(item => ({
        id: item.id,
        name: item.name,
        email: item.email,
        password: item.password || 'anotador2026',
        license: item.license || 'Licencia Oficial',
        role: item.role || 'Anotador Oficial',
        status: item.status || 'Activo',
        photo: item.avatar_url || '',
        avatar_url: item.avatar_url || '',
        gamesScored: item.games_scored || 0,
        inningsLogged: item.innings_logged || 0,
        playsProcessed: item.plays_processed || 0,
        createdAt: item.updated_at
      }));
    } catch (e) {
      return null;
    }
  },

  /**
   * Authenticate user against Supabase Cloud (Table or Auth)
   */
  async authenticateCloud(identity, password) {
    if (!this.isConfigured() || !this.client) return null;

    try {
      const cleanIdentity = (identity || '').trim().toLowerCase();
      const cleanPassword = (password || '').trim();

      // 1. Timeout seguro para evitar congelamiento de UI (máx 3.5s)
      const withTimeout = (promise, ms = 3500) => {
        return Promise.race([
          promise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout Supabase')), ms))
        ]);
      };

      // 2. Buscar en tabla scorer_profiles por email
      let cloudUsers = null;
      try {
        const { data, error } = await withTimeout(
          this.client.from('scorer_profiles').select('*').eq('email', cleanIdentity)
        );
        if (!error && data && data.length > 0) {
          cloudUsers = data;
        }
      } catch (e) {}

      // 3. Si no se halló por email, intentar por nombre
      if (!cloudUsers || cloudUsers.length === 0) {
        try {
          const { data, error } = await withTimeout(
            this.client.from('scorer_profiles').select('*').ilike('name', cleanIdentity)
          );
          if (!error && data && data.length > 0) {
            cloudUsers = data;
          }
        } catch (e) {}
      }

      if (cloudUsers && cloudUsers.length > 0) {
        const found = cloudUsers.find(u => {
          const passMatch = (u.password || '').trim() === cleanPassword;
          return passMatch && u.status !== 'Inactivo';
        });

        if (found) {
          return {
            id: found.id,
            name: found.name,
            email: found.email,
            password: found.password,
            license: found.license || 'WBSC Nivel II',
            role: found.role || 'Anotador Oficial',
            status: found.status || 'Activo',
            photo: found.avatar_url || '',
            avatar_url: found.avatar_url || '',
            gamesScored: found.games_scored || 0,
            inningsLogged: found.innings_logged || 0,
            playsProcessed: found.plays_processed || 0
          };
        }
      }

      // 4. Intentar autenticación vía Supabase Auth
      try {
        const { data: authData, error: authErr } = await withTimeout(
          this.client.auth.signInWithPassword({
            email: cleanIdentity,
            password: cleanPassword
          })
        );

        if (!authErr && authData && authData.user) {
          return {
            id: authData.user.id,
            name: authData.user.user_metadata?.name || cleanIdentity.split('@')[0],
            email: authData.user.email,
            password: cleanPassword,
            license: 'Anotador Verificado Supabase',
            role: 'Anotador Oficial',
            status: 'Activo',
            photo: authData.user.user_metadata?.avatar_url || '',
            avatar_url: authData.user.user_metadata?.avatar_url || '',
            gamesScored: 0,
            inningsLogged: 0,
            playsProcessed: 0
          };
        }
      } catch (authE) {}

      return null;
    } catch (e) {
      console.warn('Excepción autenticando en nube:', e);
      return null;
    }
  }
};

// Initialize on script load
document.addEventListener('DOMContentLoaded', () => {
  SupabaseService.init();
});
