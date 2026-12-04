const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL environment variable is required');
  process.exit(1);
}

const pool = new Pool({
  connectionString,
  max: 2,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function main() {
  console.log('Seeding database...');

  // 1. Ensure at least one Category exists (needed for Company and Party)
  const category = await prisma.category.findFirst();
  if (!category) {
    console.log('Creating default category...');
    await prisma.category.create({
      data: {
        categoryName: 'General Category',
      },
    });
  }

  // 1.1 Seed Global Keywords (Independent of categories)
  console.log('Seeding initial global keywords...');
  const initialKeywords = [
    'ইলেকট্রনিক্স',
    'কম্পিউটার',
    'মোবাইল',
    'ল্যাপটপ',
    'চাল',
    'খাদ্যপণ্য',
    'কৃষিপণ্য',
    'গম',
    'ডাল',
    'সিমেন্ট',
    'রড',
  ];
  await prisma.keyword.createMany({
    data: initialKeywords.map((name) => ({ name })),
    skipDuplicates: true,
  });

  console.log('Database seeding complete successfully!');
}

main()
  .catch((e) => {
    console.error('Error seeding database:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
