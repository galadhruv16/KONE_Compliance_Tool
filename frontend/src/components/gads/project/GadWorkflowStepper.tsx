import React from 'react';
import type { GadProjectStep } from '../../../types/gad.js';

const WIZARD_STEPS: Array<{ step: GadProjectStep; num: number; title: string; desc: string }> = [
  { step: 'setup', num: 1, title: 'Project & Roster', desc: 'Count & G-sheet names' },
  { step: 'upload', num: 2, title: 'Upload & Cleanup', desc: 'SL + Approved drawings' },
  { step: 'roster', num: 3, title: 'Verify Elevators', desc: 'G-sheet conflict check' },
  { step: 'mapping', num: 4, title: 'Map Sheets', desc: 'Pair drawings & lock' },
  { step: 'processing', num: 5, title: 'Live Analysis', desc: 'Extract & compare' },
  { step: 'results', num: 6, title: 'MS2 Results', desc: 'Action summary & export' },
];

interface GadWorkflowStepperProps {
  activeStep: GadProjectStep;
  hasRosterSetup?: boolean;
  bothUploaded: boolean;
  isRosterConfirmed?: boolean;
  isDiscovered?: boolean;
  isMapped: boolean;
  isCompared: boolean;
  isBusy?: boolean;
  onSelectStep?: (step: GadProjectStep) => void;
}

export const GadWorkflowStepper: React.FC<GadWorkflowStepperProps> = ({
  activeStep,
  hasRosterSetup = false,
  bothUploaded,
  isRosterConfirmed = false,
  isDiscovered = false,
  isMapped,
  isCompared,
  isBusy = false,
  onSelectStep,
}) => (
  <nav aria-label="GAD Workflow Steps" style={stepperGridStyle}>
    {WIZARD_STEPS.map((item) => {
      const isActive = activeStep === item.step;
      const isCompleted =
        (item.step === 'setup' && hasRosterSetup) ||
        (item.step === 'upload' && bothUploaded) ||
        (item.step === 'roster' && isRosterConfirmed) ||
        (item.step === 'mapping' && isMapped) ||
        (item.step === 'processing' && isCompared) ||
        (item.step === 'results' && isCompared);
      const isReachable =
        item.step === 'setup' ||
        item.step === 'upload' ||
        (item.step === 'roster' && bothUploaded) ||
        (item.step === 'mapping' && (isDiscovered || isRosterConfirmed || isMapped)) ||
        (item.step === 'processing' && (isMapped || isCompared)) ||
        (item.step === 'results' && isCompared);
      const canClick = Boolean(onSelectStep && isReachable && !isBusy);

      return (
        <button
          key={item.step}
          type="button"
          disabled={!canClick}
          onClick={() => {
            if (canClick) onSelectStep?.(item.step);
          }}
          style={{
            textAlign: 'left',
            borderRadius: '10px',
            border: `1.5px solid ${
              isActive ? '#0055D4' : isCompleted ? '#059669' : '#E2E8F0'
            }`,
            backgroundColor: isActive ? '#EFF6FF' : isCompleted ? '#FFFFFF' : '#F8FAFC',
            padding: '10px 12px',
            cursor: canClick ? 'pointer' : isBusy && !isActive ? 'not-allowed' : 'default',
            opacity: isBusy && !isActive ? 0.55 : isReachable || isActive ? 1 : 0.55,
            transition: 'border-color 140ms ease, background-color 140ms ease',
          }}
        >
          <div
            style={{
              fontSize: '12px',
              fontWeight: 700,
              color: isActive ? '#0055D4' : isCompleted ? '#059669' : '#334155',
              marginBottom: '2px',
              whiteSpace: 'nowrap',
            }}
          >
            {isCompleted && !isActive ? '✓ ' : ''}
            {item.num}. {item.title}
          </div>
          <div style={{ fontSize: '11px', color: '#64748B', lineHeight: 1.3 }}>
            {item.desc}
          </div>
        </button>
      );
    })}
  </nav>
);

const stepperGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: '10px',
  marginBottom: '20px',
};
