import React from 'react';
import { gadProjectDetailStyles as styles } from './GadProjectDetail.styles.js';

const WORKFLOW_STEPS = [
  { id: 1, title: '1. Upload Compiled PDFs', desc: 'Supply-Line VariPDM + Customer-Approved' },
  { id: 2, title: '2. Clean & Skip Admin Pages', desc: 'Fix scan rotation, separate SDS/emails' },
  { id: 3, title: '3. Discover & Map Elevators', desc: 'Sheet types, lifts & Similar To rules' },
  {
    id: 4,
    title: '4. Dimension Table & MS2',
    desc: 'Elevator-wise verification, floor charts & MS2 verdict',
  },
];

interface GadWorkflowStepperProps {
  bothUploaded: boolean;
  isTriaged: boolean;
  isMapped: boolean;
  isCompared: boolean;
}

export const GadWorkflowStepper: React.FC<GadWorkflowStepperProps> = ({
  bothUploaded,
  isTriaged,
  isMapped,
  isCompared,
}) => (
  <div style={styles.stepperGrid}>
    {WORKFLOW_STEPS.map((step, idx) => {
      const isCompleted =
        (idx === 0 && bothUploaded) ||
        (idx === 1 && isTriaged) ||
        (idx === 2 && isMapped) ||
        (idx === 3 && isCompared);
      const isActive =
        (idx === 0 && !bothUploaded) ||
        (idx === 1 && bothUploaded && !isTriaged) ||
        (idx === 2 && isTriaged && !isMapped) ||
        (idx === 3 && isMapped && !isCompared);

      return (
        <div
          key={step.id}
          style={{
            ...styles.stepCard,
            borderColor: isCompleted ? '#059669' : isActive ? '#0055D4' : '#E2E8F0',
            backgroundColor: isActive || isCompleted ? '#FFFFFF' : '#F8FAFC',
          }}
        >
          <div
            style={{
              ...styles.stepTitle,
              color: isCompleted ? '#059669' : isActive ? '#0055D4' : '#334155',
            }}
          >
            {step.title}
          </div>
          <div style={styles.stepDesc}>{step.desc}</div>
        </div>
      );
    })}
  </div>
);
