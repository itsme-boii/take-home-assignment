interface Props {
  versionNumber: number;
  /** The version that becomes current again. */
  previousNumber: number;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function WithdrawConfirmation(props: Props) {
  const { versionNumber, previousNumber, busy, onConfirm, onCancel } = props;
  return (
    <div
      className="notice confirm"
      role="alertdialog"
      aria-label={`Withdraw version ${versionNumber}`}
    >
      <span>
        <strong>Withdraw version {versionNumber}?</strong> It will no longer be used, and version{" "}
        {previousNumber} takes over again. You can still view version {versionNumber} in history.
      </span>
      <span className="actions">
        <button type="button" className="primary" disabled={busy} onClick={onConfirm}>
          Withdraw
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Keep it
        </button>
      </span>
    </div>
  );
}
