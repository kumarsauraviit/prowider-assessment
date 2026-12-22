import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
try {
  for (let id = 1; id <= 3; id++) {
    await db.service.upsert({ where: { id }, update: { name: `Service ${id}` }, create: { id, name: `Service ${id}` } });

  }
  for (const rule of [
    { serviceId: 1, mandatoryProviderId: 1, secondMandatoryProviderId: null, rotationPool: '234' },
    { serviceId: 2, mandatoryProviderId: 5, secondMandatoryProviderId: null, rotationPool: '678' },
    { serviceId: 3, mandatoryProviderId: 1, secondMandatoryProviderId: 4, rotationPool: '235678' },
  ]) {
    await db.allocationRule.upsert({ where: { serviceId: rule.serviceId }, update: {}, create: rule });
  }
  for (let id = 1; id <= 8; id++) {
    await db.provider.upsert({ where: { id }, update: {}, create: { id, name: `Provider ${id}`, monthlyLimit: 10 } });
    for (const serviceId of [id <= 4 ? 1 : 2, 3]) {
      await db.providerService.upsert({ where: { providerId_serviceId: { providerId: id, serviceId } }, update: {}, create: { providerId: id, serviceId } });
    }
  }
} finally {
  await db.$disconnect();
}

