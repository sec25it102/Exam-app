# Online Exam Portal (starter)
1. Install Node.js, MySQL Server and MySQL Workbench.
2. In Workbench, open database.sql and run the whole script.
3. Copy .env.example to .env and put in your MySQL password.
4. In this folder run: npm install
5. Run: node server.js, then open http://localhost:3000

To make an admin or teacher, register first, then run in Workbench:
UPDATE exam_portal.users SET role='admin' WHERE email='you@example.com';
