import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { errorMessage, get } from '../api';
import { Icon } from '../components/Icon';
import { PublicShell } from '../components/Layout';
import { Callout, Field, Spinner } from '../components/ui';
import { fmtDateTime } from '../format';
import type { VerifyResult } from '../types';

/** Public page: anyone holding a printed report can confirm it is genuine. No login, no patient identifiers. */
export function VerifyPage() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const [input, setInput] = useState(code);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setInput(code);
    setResult(null);
    setErr('');
    if (!code) return;
    const ctl = new AbortController();
    setLoading(true);
    get<VerifyResult>(`/api/verify/${encodeURIComponent(code.trim().toUpperCase())}`, ctl.signal)
      .then(setResult)
      .catch((e) => {
        if (!ctl.signal.aborted) setErr(errorMessage(e));
      })
      .finally(() => setLoading(false));
    return () => ctl.abort();
  }, [code]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const c = input.trim().toUpperCase();
    if (c) navigate(`/verify/${encodeURIComponent(c)}`);
  };

  return (
    <PublicShell>
      <div className="card auth-card">
        <h1>Verify an EEG report</h1>
        <p className="muted">Enter the verification code printed at the bottom of a NeuroRead report to confirm it is genuine and current.</p>
        <form onSubmit={submit} className="verify-form">
          <Field label="Verification code" htmlFor="v-code" hint="Looks like V-7KQ2MX">
            <input
              id="v-code"
              className="input input-mono"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="V-XXXXXX"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={16}
            />
          </Field>
          <button type="submit" className="btn btn-primary" disabled={!input.trim() || loading}>
            Verify
          </button>
        </form>

        <div aria-live="polite">
          {loading && <Spinner label="Checking…" />}
          {err && <Callout tone="danger">{err}</Callout>}
          {result && !loading && <VerifyOutcome r={result} code={code} />}
        </div>
      </div>
    </PublicShell>
  );
}

function VerifyOutcome({ r, code }: { r: VerifyResult; code: string }) {
  if (!r.valid) {
    return (
      <div className="verify-result bad">
        <div className="verify-badge"><Icon name="x" size={28} /></div>
        <div>
          <h2>Not found ✗</h2>
          <p>
            No NeuroRead report has the code <b className="mono">{code.toUpperCase()}</b>. Check the code for typos (codes never contain the
            letters O or I, or the digits 0 or 1). If it still does not match, the document may not be genuine — contact the clinic that issued it.
          </p>
        </div>
      </div>
    );
  }
  const superseded = r.current === false;
  return (
    <div className={`verify-result ${superseded ? 'warn' : 'ok'}`}>
      <div className="verify-badge"><Icon name={superseded ? 'alert' : 'check'} size={28} /></div>
      <div className="grow">
        <h2>{superseded ? 'Genuine, but superseded by a newer version' : 'Genuine report ✓'}</h2>
        {superseded ? (
          <p>This report was issued by NeuroRead but has since been amended. Ask the clinic for the latest version of the report.</p>
        ) : (
          <p>This is the current, signed version of the report.</p>
        )}
        <dl className="kv">
          <dt>Study</dt><dd className="mono">{r.study_code}</dd>
          <dt>Version</dt><dd>{r.version}</dd>
          <dt>Clinic</dt><dd>{r.clinic}</dd>
          <dt>Signed by</dt><dd>{r.signed_by ?? '—'}{r.registration_no ? ` (Reg. ${r.registration_no})` : ''}</dd>
          <dt>Signed on</dt><dd>{fmtDateTime(r.signed_at)}</dd>
          <dt>Classification</dt><dd>{r.classification ? r.classification.charAt(0).toUpperCase() + r.classification.slice(1) : '—'}</dd>
          {r.signature_hash && (
            <>
              <dt>Signature</dt>
              <dd className="mono small break">{r.signature_hash}</dd>
            </>
          )}
        </dl>
        <p className="fine">For privacy, patient details are never shown on this page.</p>
      </div>
    </div>
  );
}
