import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SCHEMA_PATH = path.join(ROOT_DIR, 'db', 'schema.sql');

export const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'data', 'classlens.db');

export function openDatabase(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);
  seedIfEmpty(db);
  return db;
}

function seedIfEmpty(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (count > 0) return;

  const insertUser = db.prepare(
    'INSERT INTO users (name, email, password_hash, role, department) VALUES (?, ?, ?, ?, ?)'
  );
  const facultyId = Number(
    insertUser.run(
      'Prof. Ananya Sharma',
      'faculty@classlens.local',
      hashPassword('Teach@123'),
      'faculty',
      'CSE'
    ).lastInsertRowid
  );
  const studentId = Number(
    insertUser.run(
      'Rohan Verma',
      'student@classlens.local',
      hashPassword('Study@123'),
      'student',
      'CSE'
    ).lastInsertRowid
  );

  const insertLecture = db.prepare(
    'INSERT INTO lecture_sessions (join_code, title, course_code, faculty_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertTopic = db.prepare(
    'INSERT INTO topics (session_id, title, order_idx, summary_note) VALUES (?, ?, ?, ?)'
  );
  const insertPulse = db.prepare(
    'INSERT INTO pace_pulses (session_id, topic_id, signal, client_key, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const insertDoubt = db.prepare(
    `INSERT INTO doubts (
      session_id, topic_id, author_name, author_user_id, is_anonymous,
      question, status, faculty_answer, answered_by, created_at, answered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertUpvote = db.prepare(
    'INSERT OR IGNORE INTO doubt_upvotes (doubt_id, voter_key) VALUES (?, ?)'
  );
  const insertPoll = db.prepare(
    'INSERT INTO polls (session_id, topic_id, question, options_json, correct_idx, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertVote = db.prepare(
    'INSERT OR IGNORE INTO poll_votes (poll_id, voter_key, selected_idx) VALUES (?, ?, ?)'
  );

  const now = Date.now();
  const minsAgo = (m) => new Date(now - m * 60 * 1000).toISOString();

  // Session 1: Live DSA Lecture
  const dsaId = Number(
    insertLecture.run(
      'DSA101',
      'Recursion, Call Stack & Time Complexity',
      'CS201',
      facultyId,
      'live',
      minsAgo(48)
    ).lastInsertRowid
  );

  const dsaTopics = [
    ['Base Case & Recursive Calls', 'Every recursive function needs a termination base case to stop infinite stack growth.'],
    ['Call Stack Memory Trace', 'Visualize how stack frames are pushed on call and popped when returning.'],
    ['Recursion Tree & Big-O', 'Count total nodes and work per level to derive T(n) accurately.'],
    ['Tail Recursion Optimization', 'Compare standard recursion vs accumulator-based tail calls.'],
  ].map(([title, note], idx) =>
    Number(insertTopic.run(dsaId, title, idx + 1, note).lastInsertRowid)
  );

  // Set active topic to Topic 3 (Recursion Tree & Big-O)
  db.prepare('UPDATE lecture_sessions SET active_topic_id = ? WHERE id = ?').run(dsaTopics[2], dsaId);

  // Seed realistic pace signals showing confusion spike on Topic 3
  const dsaPulses = [
    [dsaTopics[0], 'Clear', 12],
    [dsaTopics[0], 'Need Example', 2],
    [dsaTopics[1], 'Clear', 7],
    [dsaTopics[1], 'Too Fast', 5],
    [dsaTopics[1], 'Need Example', 4],
    [dsaTopics[2], 'Clear', 3],
    [dsaTopics[2], 'Too Fast', 9],
    [dsaTopics[2], 'Need Example', 11],
    [dsaTopics[3], 'Clear', 2],
    [dsaTopics[3], 'Need Example', 3],
  ];
  let pulseIdx = 1;
  for (const [topicId, signal, count] of dsaPulses) {
    for (let i = 0; i < count; i++) {
      insertPulse.run(dsaId, topicId, signal, `seed_client_${pulseIdx++}`, minsAgo(Math.max(1, 42 - i)));
    }
  }

  // Seed doubts
  const d1 = Number(
    insertDoubt.run(
      dsaId,
      dsaTopics[2],
      'Anonymous Student',
      null,
      1,
      'Why does Fibonacci recursion take O(2^n) instead of O(n^2) when each call only makes 2 recursive calls?',
      'Open',
      '',
      '',
      minsAgo(16),
      null
    ).lastInsertRowid
  );
  ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'].forEach((k) => insertUpvote.run(d1, k));

  const d2 = Number(
    insertDoubt.run(
      dsaId,
      dsaTopics[1],
      'Anonymous Student',
      null,
      1,
      'Can you trace a 3-element call stack step by step showing which line resumes after the inner call returns?',
      'Open',
      '',
      '',
      minsAgo(21),
      null
    ).lastInsertRowid
  );
  ['v1', 'v2', 'v3', 'v4', 'v5'].forEach((k) => insertUpvote.run(d2, k));

  const d3 = Number(
    insertDoubt.run(
      dsaId,
      dsaTopics[0],
      'Rohan Verma',
      studentId,
      0,
      'What exact error happens if a recursive function forgets the base case in C vs Python?',
      'Answered',
      'Both hit stack overflow: C typically crashes with a segmentation fault, while Python safely raises RecursionError after ~1,000 nested calls.',
      'Prof. Ananya Sharma',
      minsAgo(35),
      minsAgo(28)
    ).lastInsertRowid
  );
  ['v1', 'v2', 'v3'].forEach((k) => insertUpvote.run(d3, k));

  const d4 = Number(
    insertDoubt.run(
      dsaId,
      dsaTopics[2],
      'Anonymous Student',
      null,
      1,
      'How do we decide whether to draw a recursion tree or apply the Master Theorem directly in exams?',
      'Open',
      '',
      '',
      minsAgo(9),
      null
    ).lastInsertRowid
  );
  ['v1', 'v2', 'v3', 'v4'].forEach((k) => insertUpvote.run(d4, k));

  // Seed active Concept Check poll
  const poll1 = Number(
    insertPoll.run(
      dsaId,
      dsaTopics[2],
      'What is the time complexity of naive recursive Fibonacci fib(n)?',
      JSON.stringify(['O(n)', 'O(n log n)', 'O(n²)', 'O(2ⁿ)']),
      3,
      1,
      minsAgo(12)
    ).lastInsertRowid
  );
  const poll1Votes = [
    ['p1', 3], ['p2', 3], ['p3', 2], ['p4', 2], ['p5', 2], ['p6', 1], ['p7', 3], ['p8', 2], ['p9', 0], ['p10', 3], ['p11', 2], ['p12', 3],
  ];
  for (const [vk, sel] of poll1Votes) insertVote.run(poll1, vk, sel);

  // Completed earlier poll
  const poll2 = Number(
    insertPoll.run(
      dsaId,
      dsaTopics[0],
      'Which memory region stores active function calls and local variables?',
      JSON.stringify(['Heap', 'Call Stack', 'Static Data', 'Disk Cache']),
      1,
      0,
      minsAgo(38)
    ).lastInsertRowid
  );
  [['q1', 1], ['q2', 1], ['q3', 1], ['q4', 0], ['q5', 1], ['q6', 1], ['q7', 1]].forEach(([vk, sel]) =>
    insertVote.run(poll2, vk, sel)
  );

  // Session 2: Completed DBMS Review Session
  const dbmsId = Number(
    insertLecture.run(
      'DBMS2',
      'Database Normalization (1NF to BCNF)',
      'CS304',
      facultyId,
      'ended',
      minsAgo(60 * 26)
    ).lastInsertRowid
  );
  const dbmsTopics = [
    ['Functional Dependencies', 'Identify X → Y relationships from real table constraints.'],
    ['1NF, 2NF & Partial Keys', 'Remove repeating groups and partial dependencies on composite keys.'],
    ['3NF vs BCNF Edge Cases', 'Understand overlapping candidate keys that satisfy 3NF but fail BCNF.'],
  ].map(([title, note], idx) =>
    Number(insertTopic.run(dbmsId, title, idx + 1, note).lastInsertRowid)
  );
  db.prepare('UPDATE lecture_sessions SET active_topic_id = ? WHERE id = ?').run(dbmsTopics[2], dbmsId);

  const dbmsPulses = [
    [dbmsTopics[0], 'Clear', 10],
    [dbmsTopics[1], 'Clear', 8],
    [dbmsTopics[1], 'Need Example', 3],
    [dbmsTopics[2], 'Too Fast', 6],
    [dbmsTopics[2], 'Need Example', 8],
    [dbmsTopics[2], 'Clear', 2],
  ];
  for (const [topicId, signal, count] of dbmsPulses) {
    for (let i = 0; i < count; i++) {
      insertPulse.run(dbmsId, topicId, signal, `dbms_seed_${pulseIdx++}`, minsAgo(60 * 25));
    }
  }
  const dDbms = Number(
    insertDoubt.run(
      dbmsId,
      dbmsTopics[2],
      'Anonymous Student',
      null,
      1,
      'Could you share one short table that passes 3NF but violates BCNF?',
      'Answered',
      'A (Student, Course, Instructor) table where Instructor → Course and (Student, Course) is a key passes 3NF (Course is prime) but fails BCNF because Instructor is not a superkey.',
      'Prof. Ananya Sharma',
      minsAgo(60 * 25),
      minsAgo(60 * 24)
    ).lastInsertRowid
  );
  ['d1', 'd2', 'd3', 'd4', 'd5'].forEach((k) => insertUpvote.run(dDbms, k));
}
