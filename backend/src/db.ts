import { PrismaClient } from '@prisma/client';
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
export const db = new PrismaClient();
