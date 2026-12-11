import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../db';

/**
 * Three roles, plus superadmin for platform-level work across organisations.
 *
 *   viewer   read only. This is what signing in with Microsoft grants.
 *   auditor  runs calculations, uploads data, enters forecasts.
 *   admin    adds users, reads the audit log, everything else.
 *
 * Ranked, so a check can ask for "auditor or above" rather than listing roles.
 */
export const ROLES = ['viewer', 'auditor', 'admin', 'superadmin'] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<string, number> = {
  viewer: 1,
  auditor: 2,
  admin: 3,
  superadmin: 4,
};

export const rankOf = (role: string | undefined): number => RANK[role ?? ''] ?? 0;

export interface AuthPayload {
  id: number;
  orgId: number;
  role: Role | string;
  email?: string;
  sessionVersion?: number;
  orgVersion?: number;
  impersonator?: { id: number; sessionVersion: number };
}

export interface AuthRequest extends Request {
  user?: AuthPayload;
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const token = authHeader.split(' ')[1];
    const secret = process.env.JWT_SECRET;

    if (!secret) {
      console.error('JWT_SECRET not set');
      return res.status(500).json({ error: 'Server misconfigured' });
    }

    const decoded = jwt.verify(token, secret) as AuthPayload;
    const [[user]]: any = await pool.query(
      `SELECT u.id, u.org_id, u.role, u.email, u.session_version, o.session_version AS org_version,
              o.is_active AS org_active, a.is_active AS actor_active, a.role AS actor_role,
              a.session_version AS actor_version
         FROM users u LEFT JOIN organizations o ON o.id=u.org_id
         LEFT JOIN users a ON a.id=? WHERE u.id=? AND u.is_active=1`,
      [decoded.impersonator?.id ?? null, decoded.id],
    );
    if (!user || Number(user.org_id) !== Number(decoded.orgId) || user.role !== decoded.role
        || Number(user.session_version) !== (decoded.sessionVersion ?? 0)
        || (user.role !== 'superadmin' && (!user.org_active || Number(user.org_version) !== (decoded.orgVersion ?? 0)))
        || (decoded.impersonator && (!user.actor_active || user.actor_role !== 'superadmin'
            || Number(user.actor_version) !== decoded.impersonator.sessionVersion))) {
      return res.status(401).json({ ok: false, error: 'Session revoked. Sign in again.' });
    }
    req.user = { ...decoded, email: user.email, sessionVersion: Number(user.session_version) };

    next();
  } catch (err) {
    // An expired token is routine, not an incident — do not log it as an error.
    const expired = (err as Error)?.name === 'TokenExpiredError';
    if (!expired && !(err instanceof jwt.JsonWebTokenError)) {
      console.error('Auth lookup error:', err);
      return res.status(503).json({ error: 'Sign-in verification is temporarily unavailable.' });
    }
    return res.status(401).json({ error: expired ? 'Session expired' : 'Invalid token' });
  }
};

/**
 * Require a minimum role. Ranked rather than exact, so `requireRole('auditor')`
 * admits auditors, admins and superadmins — adding a higher role later cannot
 * silently lock it out of routes it should reach.
 */
export const requireRole =
  (minimum: Role) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    if (rankOf(req.user.role) < rankOf(minimum)) {
      return res.status(403).json({
        ok: false,
        error: `This action needs the ${minimum} role. You are signed in as ${req.user.role}.`,
      });
    }
    next();
  };

export const requireAuditor = requireRole('auditor');
export const requireAdmin = requireRole('admin');

export const requireSuperadmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user || req.user.role !== 'superadmin') {
    return res.status(403).json({ ok: false, error: 'Superadmin access required' });
  }
  next();
};

/**
 * The shape of a user that is safe to send to the browser.
 *
 * Both /login and /me previously returned `SELECT *`, which put password_hash
 * into every login response. Every route that returns a user goes through this.
 */
export const publicUser = (row: any) => ({
  id: row.id,
  orgId: row.org_id ?? row.orgId,
  name: row.name,
  email: row.email,
  role: row.role,
  authProvider: row.auth_provider ?? 'local',
  isActive: row.is_active === undefined ? true : Boolean(row.is_active),
  lastLoginAt: row.last_login_at ?? null,
  createdAt: row.created_at ?? null,
});
