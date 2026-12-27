import React from "react";
import { useTranslation } from "../../i18n";
import { resolveDaYinIdentity } from "../../sim/dayinCanon";
import type { AttireTier, WorldState } from "../../sim/types";

export interface DaYinTitleBadgeProps {
  state: WorldState;
  charId: string;
  mode: "compact" | "full";
  variant?: "paper" | "glass";
  testId?: string;
}

export function getAttireTierClass(tier: AttireTier): "green" | "crimson" | "purple" {
  if (tier === "purple_gold") return "purple";
  if (tier === "crimson_silver") return "crimson";
  return "green";
}

export function getAttireDotClass(tier: AttireTier): string {
  return `ir-attire-dot ir-attire-dot--${getAttireTierClass(tier)}`;
}

const AttireSealSvg: React.FC<{ tier: AttireTier }> = ({ tier }) => {
  if (tier === "purple_gold") {
    // 12x12 Chi-dragon gold seal (螭纽金印)
    return (
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M3.2 4.3C3.2 2.4 4.4 1.5 6 1.5C7.6 1.5 8.8 2.4 8.8 4.3"
          stroke="#f2cf84"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <circle cx="6" cy="2.9" r="0.9" fill="#fae2a8" />
        <rect
          x="1.6"
          y="4.4"
          width="8.8"
          height="6.2"
          rx="1"
          fill="rgba(230,193,108,0.22)"
          stroke="#e6c16c"
          strokeWidth="1.1"
        />
        <path d="M3.4 6.5H8.6M6 5.4V9.4M3.8 8.6H8.2" stroke="#fae2a8" strokeWidth="0.9" />
      </svg>
    );
  }
  if (tier === "crimson_silver") {
    // 12x12 Tortoise-knop silver seal (银印绯绶)
    return (
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M4 4.5L5 2.4H7L8 4.5"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        <rect
          x="1.8"
          y="4.6"
          width="8.4"
          height="5.8"
          rx="0.9"
          stroke="currentColor"
          strokeWidth="1.1"
          fill="currentColor"
          fillOpacity="0.14"
        />
        <path d="M3.8 6.8H8.2M3.8 8.5H8.2" stroke="currentColor" strokeWidth="0.9" />
      </svg>
    );
  }
  // 12x12 Bronze ribbon-knot seal (铜印青绶)
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <circle cx="6" cy="3" r="1.4" stroke="currentColor" strokeWidth="1.1" />
      <rect
        x="2"
        y="4.8"
        width="8"
        height="5.6"
        rx="0.8"
        stroke="currentColor"
        strokeWidth="1.1"
        fill="currentColor"
        fillOpacity="0.12"
      />
      <path d="M4.2 6.8H7.8M6 6.2V9" stroke="currentColor" strokeWidth="0.9" />
    </svg>
  );
};

export const DaYinTitleBadge: React.FC<DaYinTitleBadgeProps> = ({
  state,
  charId,
  mode,
  variant = "paper",
  testId,
}) => {
  const { t } = useTranslation("common");
  const identity = resolveDaYinIdentity(state, charId);
  const tierClass = getAttireTierClass(identity.attireTier);
  const chipClass = `ir-attire-chip ir-attire-chip--${tierClass}${
    variant === "glass" ? " ir-attire-chip--glass" : ""
  }`;

  const attireLabel = identity.isSpecialPurpleGrant
    ? t("attire.specialPurple")
    : identity.attireTier === "purple_gold"
    ? t("attire.purple_gold")
    : identity.attireTier === "crimson_silver"
    ? t("attire.crimson_silver")
    : t("attire.green_bronze");

  if (mode === "compact") {
    return (
      <span
        className={`${chipClass} ir-dayin-badge-compact`}
        title={identity.fullPatent}
        data-testid={testId}
      >
        <AttireSealSvg tier={identity.attireTier} />
        {identity.isSpecialPurpleGrant && (
          <span aria-hidden="true" style={{ color: "#f6cf78", fontSize: 10 }}>
            ★
          </span>
        )}
        <span className="ir-dayin-badge-compact-text">{identity.realPostTitle}</span>
      </span>
    );
  }

  const segments: Array<{ key: string; text: string; isPost?: boolean }> = [];
  if (identity.peerageTitle) {
    segments.push({ key: "peerage", text: identity.peerageTitle });
  }
  if (identity.gradeTitle) {
    segments.push({ key: "grade", text: identity.gradeTitle });
  }
  if (identity.accoladeTitle) {
    segments.push({ key: "accolade", text: identity.accoladeTitle });
  }
  if (identity.realPostTitle) {
    segments.push({ key: "post", text: identity.realPostTitle, isPost: true });
  }

  return (
    <div
      className={`ir-dayin-badge-full${variant === "glass" ? " ir-dayin-badge-full--glass" : ""}`}
      title={`${t("canonBadge.patentLabel")}: ${identity.fullPatent}`}
      data-testid={testId}
    >
      <span className={chipClass}>
        <AttireSealSvg tier={identity.attireTier} />
        <span>{attireLabel}</span>
        {identity.isSpecialPurpleGrant && (
          <span aria-hidden="true" style={{ color: "#f6cf78", fontSize: 10 }}>
            ★
          </span>
        )}
      </span>
      {segments.map((seg, idx) => (
        <React.Fragment key={seg.key}>
          {idx > 0 && (
            <span className="ir-dayin-patent-sep" aria-hidden="true">
              ·
            </span>
          )}
          <span className={seg.isPost ? "ir-dayin-patent-post" : "ir-dayin-patent-seg"}>
            {seg.text}
          </span>
        </React.Fragment>
      ))}
    </div>
  );
};
