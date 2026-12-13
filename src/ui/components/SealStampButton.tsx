import React, { useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";

export interface SealStampButtonProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  testId?: string;
  title?: string;
  silent?: boolean;
}

export const SealStampButton: React.FC<SealStampButtonProps> = ({
  label,
  onClick,
  disabled = false,
  className = "",
  testId,
  title,
  silent = false,
}) => {
  const [stamped, setStamped] = useState(false);

  const handleClick = () => {
    if (disabled) return;
    setStamped(false);
    requestAnimationFrame(() => setStamped(true));
    if (!silent) {
      playCue("seal_stamp");
    }
    onClick();
  };

  return (
    <button
      type="button"
      className={`ir-seal-btn ${stamped ? "stamped" : ""} ${className}`.trim()}
      onClick={handleClick}
      disabled={disabled}
      data-testid={testId}
      title={title}
      onAnimationEnd={() => setStamped(false)}
    >
      <span aria-hidden="true" style={{ fontSize: "0.9em", opacity: 0.9 }}>
        印
      </span>
      <span>{label}</span>
    </button>
  );
};
