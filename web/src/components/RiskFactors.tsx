import type { StudentRiskAlert } from '../types/api';
import { RULE_LABEL } from '../charts/charts';
import { RiskBadge, fmtDate } from './ui';

/**
 * Explains a risk score: each factor shows the observed value, the threshold and the points it added.
 * Staff see the server's suggested action; students see the tip the server wrote for them
 * (the API never sends a student the staff suggestion).
 */
export function RiskExplanation({
  alert,
  audience = 'staff',
  showHeader = true,
}: {
  alert: StudentRiskAlert;
  audience?: 'staff' | 'student';
  showHeader?: boolean;
}) {
  return (
    <div className="stack" style={{ gap: 10 }}>
      {showHeader && (
        <div className="row">
          <RiskBadge level={alert.level} score={alert.score} />
          <span className="subtle">
            {alert.course.code} · evaluated {fmtDate(alert.computedAt)}
            {alert.previousLevel &&
              alert.previousLevel !== alert.level &&
              ` · was ${alert.previousLevel.toLowerCase()}`}
          </span>
        </div>
      )}
      {alert.factors.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          No risk factors triggered. Keep it up!
        </p>
      ) : (
        alert.factors.map((f) => (
          <div key={f.rule} className={`factor${f.severity === 'CRITICAL' ? ' critical' : ''}`}>
            <div className="factor-head">
              <span>{RULE_LABEL[f.rule] ?? f.rule}</span>
              <span className="subtle num">
                +{f.points} pts · {f.severity === 'CRITICAL' ? 'critical' : 'warning'}
              </span>
            </div>
            <span className="muted">{f.message}</span>
            {audience === 'staff' ? (
              <span className="subtle">Suggested action: {f.suggestion}</span>
            ) : (
              <span className="subtle">Tip: {f.suggestion}</span>
            )}
          </div>
        ))
      )}
    </div>
  );
}
