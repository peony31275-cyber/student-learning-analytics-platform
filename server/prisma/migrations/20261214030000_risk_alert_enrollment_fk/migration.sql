-- A risk alert belongs to one enrollment (same studentId and courseId).
-- Deleting the enrollment deletes the alert; until then a dropped enrollment
-- keeps its alert (and the staff note) as history, excluded from counts at read time.
--
-- Preflight (read-only) before deploying to an existing database; must return 0:
--   SELECT count(*) FROM risk_alerts r
--   LEFT JOIN enrollments e ON e."studentId" = r."studentId" AND e."courseId" = r."courseId"
--   WHERE e.id IS NULL;

-- AddForeignKey
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_studentId_courseId_fkey" FOREIGN KEY ("studentId", "courseId") REFERENCES "enrollments"("studentId", "courseId") ON DELETE CASCADE ON UPDATE CASCADE;
