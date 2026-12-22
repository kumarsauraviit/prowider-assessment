import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { promisify } from 'node:util';
import { Prisma } from '@prisma/client';
import { db } from '../db.js';

const scryptAsync = promisify(crypto.scrypt) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

export const SESSION_COOKIE = 'prowider_session';
const PASSWORD_KEY_LENGTH = 64;

export class AuthError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

export type PublicUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
};

function toPublicUser(user: {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: Date;
}): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function sessionTtlSeconds(): number {
  const raw = Number(process.env.SESSION_TTL_DAYS ?? 7);
  const days = Number.isFinite(raw) && raw > 0 && raw <= 90 ? raw : 7;
  return Math.floor(days * 24 * 60 * 60);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length !== PASSWORD_KEY_LENGTH * 2) return false;
  try {
    const derived = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
    const expected = Buffer.from(expectedHex, 'hex');
    return expected.length === derived.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function validateRegistration(input: {
  name: unknown;
  email: unknown;
  password: unknown;
}): { name: string; email: string; password: string } {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const email = typeof input.email === 'string' ? normalizeEmail(input.email) : '';
  const password = typeof input.password === 'string' ? input.password : '';

  if (!name || name.length > 80) {
    throw new AuthError('Name must be between 1 and 80 characters.', 400, 'INVALID_NAME');
  }
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError('Enter a valid email address.', 400, 'INVALID_EMAIL');
  }
  if (password.length < 8 || password.length > 200) {
    throw new AuthError('Password must be between 8 and 200 characters.', 400, 'INVALID_PASSWORD');
  }
  return { name, email, password };
}

export async function registerUser(input: {
  name: unknown;
  email: unknown;
  password: unknown;
}): Promise<PublicUser> {
  const { name, email, password } = validateRegistration(input);
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    throw new AuthError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
  }
  const passwordHash = await hashPassword(password);
  try {
    const user = await db.user.create({
      data: { name, email, passwordHash },
      select: { id: true, name: true, email: true, role: true, createdAt: true },
    });
    return toPublicUser(user);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AuthError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
    }
    throw error;
  }
}

export async function loginUser(input: {
  email: unknown;
  password: unknown;
}): Promise<PublicUser> {
  const email = typeof input.email === 'string' ? normalizeEmail(input.email) : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!email || !password) {
    throw new AuthError('Enter your email and password.', 400, 'MISSING_CREDENTIALS');
  }
  const user = await db.user.findUnique({ where: { email } });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw new AuthError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }
  return toPublicUser(user);
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + sessionTtlSeconds() * 1000);
  await db.session.create({ data: { tokenHash, userId, expiresAt } });
  return { token, expiresAt };
}

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(raw);
    } catch {
      result[name] = raw;
    }
  }
  return result;
}

function sessionTokenFromRequest(req: IncomingMessage): string | null {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  return token && token.length <= 512 ? token : null;
}

export async function getSessionUser(req: IncomingMessage): Promise<PublicUser | null> {
  const token = sessionTokenFromRequest(req);
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const session = await db.session.findUnique({
    where: { tokenHash },
    include: {
      user: { select: { id: true, name: true, email: true, role: true, createdAt: true } },
    },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() <= Date.now()) {
    await db.session.deleteMany({ where: { id: session.id } });
    return null;
  }
  return toPublicUser(session.user);
}

export async function deleteSessionFromRequest(req: IncomingMessage): Promise<void> {
  const token = sessionTokenFromRequest(req);
  if (!token) return;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await db.session.deleteMany({ where: { tokenHash } });
}

function secureFlag(): string {
  return process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true' ? ' Secure;' : '';
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionTtlSeconds()};${secureFlag()}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0;${secureFlag()}`;
}
