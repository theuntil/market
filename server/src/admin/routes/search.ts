import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../core/db';
import { hasPermission } from '../../core/permissions';
import { requireAuth } from '../auth';
import { parse } from '../http';

/** Komut paleti araması: pariteler, sağlayıcılar, projeler, kullanıcılar. */
export default async function searchRoutes(app: FastifyInstance) {
  app.get('/api/search', { preHandler: requireAuth }, async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().min(1).max(60) }), req.query);
    const p = req.auth!.user.permissions;
    const like = `%${q}%`;
    const sql = db();
    const [symbols, providers, projects, users] = await Promise.all([
      hasPermission(p, 'symbols.view')
        ? sql`select id, code, name, asset_class, logo_light, logo_dark, color from symbols where code ilike ${like} or name ilike ${like} or short_name ilike ${like}
            order by case when upper(code) = ${q.toUpperCase()} then 0 when code ilike ${q + '%'} then 1 else 2 end, sort limit 8`
        : [],
      hasPermission(p, 'providers.view') ? sql`select id, name, kind, logo_light, logo_dark from providers where name ilike ${like} or kind ilike ${like} limit 5` : [],
      hasPermission(p, 'projects.view') ? sql`select id, name, logo_light, logo_dark, color from projects where name ilike ${like} or slug ilike ${like} limit 5` : [],
      hasPermission(p, 'users.view') ? sql`select id, name, email, avatar_url from users where name ilike ${like} or email ilike ${like} limit 5` : [],
    ]);
    return { symbols, providers, projects, users };
  });
}
