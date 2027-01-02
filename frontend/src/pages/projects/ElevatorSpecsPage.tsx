import React, { useEffect, useMemo, useState } from 'react';
import { HighResProofViewerModal } from '../../components/common/HighResProofViewerModal.js';
import { getElevatorSpecs, getUnifiedThumbnailUrl } from '../../services/projectApi.js';
import type {
  ElevatorSpecFieldView,
  OrderFormSpecField,
  ProjectElevatorSpecsResponse,
} from '../../types/project.js';

interface ElevatorSpecsPageProps {
  projectId: string;
  elevatorId: string;
  onBackToElevators: () => void;
  onSwitchElevator: (nextElevatorId: string) => void;
  onOpenGad: () => void;
  onOpenKtocTds: () => void;
}

export const ElevatorSpecsPage: React.FC<ElevatorSpecsPageProps> = ({
  projectId,
  elevatorId,
  onBackToElevators,
  onSwitchElevator,
  onOpenGad,
  onOpenKtocTds,
}) => {
  const [data, setData] = useState<ProjectElevatorSpecsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'sl' | 'orderForm'>('sl');
  const [specSearch, setSpecSearch] = useState('');
  const [proofPage, setProofPage] = useState<{ pageNumber: number; label: string } | null>(null);

  useEffect(() => {
    setProofPage(null);
  }, [elevatorId]);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    getElevatorSpecs(projectId, elevatorId)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load elevator specs.');
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, elevatorId]);

  const filterFields = (fields: ElevatorSpecFieldView[]): ElevatorSpecFieldView[] => {
    const q = specSearch.trim().toLowerCase();
    if (!q) return fields;
    return fields.filter(
      (f) =>
        f.label.toLowerCase().includes(q) ||
        f.canonicalKey.toLowerCase().includes(q) ||
        f.value.toLowerCase().includes(q) ||
        f.component.toLowerCase().includes(q)
    );
  };

  const groupedOrderForm = useMemo(() => {
    const groups = new Map<string, OrderFormSpecField[]>();
    for (const field of data?.orderForm.elevator?.fields ?? []) {
      const cat = field.category || 'General';
      const arr = groups.get(cat) ?? [];
      arr.push(field);
      groups.set(cat, arr);
    }
    return Array.from(groups.entries());
  }, [data?.orderForm.elevator]);

  if (isLoading) {
    return (
      <main style={styles.page}>
        <div style={styles.wrap}>
          <div style={styles.stateCard}>Loading specifications for {elevatorId}...</div>
        </div>
      </main>
    );
  }

  if (error || !data) {
    return (
      <main style={styles.page}>
        <div style={styles.wrap}>
          <div style={styles.stateCard}>
            <div style={{ color: '#991B1B', fontWeight: 700, marginBottom: '8px' }}>
              {error ?? 'Elevator specifications unavailable.'}
            </div>
            <button type="button" style={styles.secondaryBtn} onClick={onBackToElevators}>
              ← Back to Elevators
            </button>
          </div>
        </div>
      </main>
    );
  }

  const { slDrawings, orderForm } = data;
  const gRows = filterFields(slDrawings.gSheetCore);
  const dimRows = filterFields(slDrawings.structuralDims);
  const mslRows = filterFields(slDrawings.mslItems);

  const renderFieldTable = (title: string, rows: ElevatorSpecFieldView[]) => {
    if (rows.length === 0) return null;
    return (
      <section style={styles.sectionCard}>
        <div style={styles.sectionHeader}>
          <h3 style={styles.sectionTitle}>{title}</h3>
          <span style={styles.sectionCount}>{rows.length}</span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>Parameter</th>
                <th style={styles.th}>Component</th>
                <th style={styles.th}>Detected SL Value</th>
                <th style={styles.th}>Status / Provenance</th>
                <th style={styles.th}>Proof</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.section}-${row.canonicalKey}-${row.sourcePage ?? 'x'}`} style={styles.tr}>
                  <td style={{ ...styles.td, fontWeight: 600 }}>{row.label}</td>
                  <td style={{ ...styles.td, color: '#64748B' }}>{row.component}</td>
                  <td style={styles.td}>
                    <div style={{ fontWeight: 700, color: '#0F172A' }}>{row.value}</div>
                    {row.isVerifiedOverride && row.rawExtractedValue !== row.value && (
                      <div style={styles.rawHint}>
                        Raw extracted: {row.rawExtractedValue}
                        {row.overrideComment ? ` • "${row.overrideComment}"` : ''}
                      </div>
                    )}
                  </td>
                  <td style={styles.td}>
                    <div style={styles.badgeGroup}>
                      {row.isVerifiedOverride && (
                        <span style={styles.verifiedOverrideBadge}>Engineer-Verified SL Override</span>
                      )}
                      {!row.isVerifiedOverride && row.verificationStatus === 'NEEDS_VERIFICATION' && (
                        <span style={styles.needsVerifyBadge} title={row.verificationNote ?? undefined}>
                          Needs Verification
                        </span>
                      )}
                      {row.inheritedFrom && (
                        <span style={styles.inheritBadge}>Similar to {row.inheritedFrom}</span>
                      )}
                      <span style={styles.provBadge}>
                        {row.sourceSheetCode
                          ? `${row.sourceSheetCode} (p.${row.sourcePage ?? '?'})`
                          : row.sourcePage
                            ? `SL p.${row.sourcePage}`
                            : 'SL'}
                      </span>
                    </div>
                  </td>
                  <td style={styles.td}>
                    {row.sourcePage !== null && (
                      <button
                        type="button"
                        style={styles.proofBtn}
                        onClick={() =>
                          setProofPage({
                            pageNumber: row.sourcePage!,
                            label: `${data.elevatorId} — ${row.label} (${row.sourceSheetCode ?? `SL p.${row.sourcePage}`})`,
                          })
                        }
                      >
                        View Proof
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  return (
    <main style={styles.page}>
      <div style={styles.wrap}>
        <div style={styles.topBar}>
          <div style={styles.breadcrumbRow}>
            <button type="button" style={styles.crumbLink} onClick={onBackToElevators}>
              ← Elevators &amp; Specs
            </button>
            <span style={{ color: '#94A3B8' }}>/</span>
            <select
              aria-label="Switch Elevator"
              value={data.elevatorId}
              onChange={(e) => onSwitchElevator(e.target.value)}
              style={styles.switcher}
            >
              {data.allElevatorIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            {data.sapNumbers.length > 0 && (
              <span style={styles.sapChip}>SAP: {data.sapNumbers[0]}</span>
            )}
          </div>
          <span style={styles.ms2Badge}>{data.ms2Status.replace(/_/g, ' ')}</span>
        </div>

        <div style={styles.tabBar}>
          <button
            type="button"
            onClick={() => setActiveTab('sl')}
            style={{ ...styles.tabBtn, ...(activeTab === 'sl' ? styles.tabBtnActive : {}) }}
          >
            Supply-Line Drawings (Latest Revision)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('orderForm')}
            style={{ ...styles.tabBtn, ...(activeTab === 'orderForm' ? styles.tabBtnActive : {}) }}
          >
            Supply-Line Order Form (KTOC)
            {orderForm.status === 'READY' && <span style={styles.readyDot}>Ready</span>}
          </button>
        </div>

        {activeTab === 'sl' ? (
          <div style={styles.tabContent}>
            <div style={styles.disclaimerBanner} role="note">
              <strong>Disclaimer:</strong> {slDrawings.disclaimer}
            </div>

            {!slDrawings.hasData ? (
              <div style={styles.stateCard}>
                <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>
                  No Supply-Line drawing specs extracted yet for {data.elevatorId}
                </h2>
                <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#475569' }}>
                  Run extraction and comparison inside Compare GADs to populate the 4 structured
                  Supply-Line specification sections automatically.
                </p>
                <button type="button" style={styles.primaryBtn} onClick={onOpenGad}>
                  Open Compare GADs →
                </button>
              </div>
            ) : (
              <>
                <div style={styles.controlsRow}>
                  <input
                    type="search"
                    value={specSearch}
                    onChange={(e) => setSpecSearch(e.target.value)}
                    placeholder="Filter specifications (e.g. load, speed, WW, door, handrail)..."
                    style={styles.searchInput}
                  />
                  <div style={styles.sourceChips}>
                    <span style={{ fontSize: '11.5px', color: '#64748B', fontWeight: 600 }}>
                      SL Source Sheets:
                    </span>
                    {slDrawings.sourceSheets.map((s) => (
                      <button
                        key={s.pageNumber}
                        type="button"
                        style={styles.sheetChipBtn}
                        onClick={() =>
                          setProofPage({ pageNumber: s.pageNumber, label: `${data.elevatorId} — ${s.label}` })
                        }
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                {renderFieldTable('1. G-Sheet Core Technical Specifications', gRows)}
                {renderFieldTable('2. Structural & Shaft Dimensions', dimRows)}
                {renderFieldTable('3. Car Interior, COP & M/S/L Items', mslRows)}

                {slDrawings.landingEquipmentInventory.length > 0 && (
                  <section style={styles.sectionCard}>
                    <div style={styles.sectionHeader}>
                      <h3 style={styles.sectionTitle}>3b. Landing Equipment Inventory</h3>
                      <span style={styles.sectionCount}>
                        {slDrawings.landingEquipmentInventory.length}
                      </span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                    <table style={styles.table}>
                      <thead>
                        <tr>
                          <th style={styles.th}>Equipment Family / Codes</th>
                          <th style={styles.th}>Count</th>
                          <th style={styles.th}>Source Sheet</th>
                        </tr>
                      </thead>
                      <tbody>
                        {slDrawings.landingEquipmentInventory.map((item, idx) => (
                          <tr key={`${item.equipmentType}-${idx}`} style={styles.tr}>
                            <td style={styles.td}>{item.equipmentType}</td>
                            <td style={{ ...styles.td, fontWeight: 700 }}>{item.totalCount}</td>
                            <td style={styles.td}>
                              {item.sourcePage !== null ? (
                                <button
                                  type="button"
                                  style={styles.proofBtn}
                                  onClick={() =>
                                    setProofPage({
                                      pageNumber: item.sourcePage!,
                                      label: `${data.elevatorId} — Landing Equipment (SL p.${item.sourcePage})`,
                                    })
                                  }
                                >
                                  {item.sheetCode ? `${item.sheetCode} (p.${item.sourcePage})` : `SL p.${item.sourcePage}`}
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </section>
                )}

                {slDrawings.floorChart && (
                  <section style={styles.sectionCard}>
                    <div style={styles.sectionHeader}>
                      <h3 style={styles.sectionTitle}>
                        4. Floor Chart Schedule ({slDrawings.floorChart.totalStops} stops)
                      </h3>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        {slDrawings.floorChart.travelSumMm !== null && (
                          <span style={styles.provBadge}>
                            Sum Travel: {slDrawings.floorChart.travelSumMm.toLocaleString()} mm
                          </span>
                        )}
                        {slDrawings.floorChart.sourcePage !== null && (
                          <button
                            type="button"
                            style={styles.proofBtn}
                            onClick={() =>
                              setProofPage({
                                pageNumber: slDrawings.floorChart!.sourcePage!,
                                label: `${data.elevatorId} — Floor Chart (SL p.${slDrawings.floorChart!.sourcePage})`,
                              })
                            }
                          >
                            View Floor Chart Proof
                          </button>
                        )}
                      </div>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={styles.table}>
                        <thead>
                          <tr>
                            <th style={styles.th}>Floor NO</th>
                            <th style={styles.th}>Floor Mark</th>
                            {slDrawings.floorChart.hasSideAColumn && <th style={styles.th}>Opening A</th>}
                            {slDrawings.floorChart.hasSideCColumn && <th style={styles.th}>Opening C</th>}
                            <th style={styles.th}>Interfloor Height (mm)</th>
                            <th style={styles.th}>Devices</th>
                          </tr>
                        </thead>
                        <tbody>
                          {slDrawings.floorChart.stops.map((st, idx) => (
                            <tr key={`${st.floorNo ?? idx}-${st.floorMark}`} style={styles.tr}>
                              <td style={styles.td}>{st.floorNo ?? '—'}</td>
                              <td style={{ ...styles.td, fontWeight: 700 }}>{st.floorMark}</td>
                              {slDrawings.floorChart!.hasSideAColumn && (
                                <td style={styles.td}>{st.serviceSideA ?? '—'}</td>
                              )}
                              {slDrawings.floorChart!.hasSideCColumn && (
                                <td style={styles.td}>{st.serviceSideC ?? '—'}</td>
                              )}
                              <td style={styles.td}>
                                {st.floorDistanceMm !== null ? `${st.floorDistanceMm} mm` : '—'}
                              </td>
                              <td style={{ ...styles.td, color: '#64748B' }}>
                                {st.landingDevices.join(', ') || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        ) : (
          <div style={styles.tabContent}>
            {orderForm.status === 'READY' && orderForm.elevator ? (
              <>
                <div style={styles.ofMetaCard}>
                  <span><strong>Source:</strong> {orderForm.sourceDocumentName ?? 'Order Form'}</span>
                  <span>•</span>
                  <span><strong>Provider:</strong> {orderForm.providerName}</span>
                  {orderForm.matchedBy && (
                    <>
                      <span>•</span>
                      <span><strong>Matched By:</strong> {orderForm.matchedBy}</span>
                    </>
                  )}
                </div>
                {groupedOrderForm.map(([category, fields]) => (
                  <section key={category} style={styles.sectionCard}>
                    <div style={styles.sectionHeader}>
                      <h3 style={styles.sectionTitle}>{category}</h3>
                      <span style={styles.sectionCount}>{fields.length}</span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                    <table style={styles.table}>
                      <thead>
                        <tr>
                          <th style={styles.th}>Parameter</th>
                          <th style={styles.th}>Value</th>
                          <th style={styles.th}>Source Ref</th>
                          <th style={styles.th}>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fields.map((f) => (
                          <tr key={`${category}-${f.parameterKey}`} style={styles.tr}>
                            <td style={{ ...styles.td, fontWeight: 600 }}>{f.parameterLabel}</td>
                            <td style={{ ...styles.td, fontWeight: 700 }}>
                              {f.value}{f.unit ? ` ${f.unit}` : ''}
                            </td>
                            <td style={{ ...styles.td, color: '#64748B' }}>
                              {[
                                f.sourcePage ? `p.${f.sourcePage}` : null,
                                f.sourceSection,
                                f.sourceReference,
                              ]
                                .filter(Boolean)
                                .join(' • ') || '—'}
                            </td>
                            <td style={{ ...styles.td, color: '#64748B' }}>{f.notes ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </section>
                ))}
              </>
            ) : (
              <div style={styles.stateCard}>
                <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>
                  Supply-Line Order Form (KTOC) — {orderForm.status === 'PENDING_MERGE' ? 'Pending Merge' : 'No Match Yet'}
                </h2>
                <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#475569' }}>
                  {orderForm.status === 'PENDING_MERGE'
                    ? 'Branch A (TDS & KTOC) is reserved for the upcoming merge. Once it writes order-form-specs.json, extracted Order Form specifications for this elevator will appear here automatically.'
                    : `No Order Form entry matched ${data.elevatorId} in ${orderForm.sourceDocumentName ?? 'order-form-specs.json'}.`}
                </p>
                <button type="button" style={styles.secondaryBtn} onClick={onOpenKtocTds}>
                  View TDS &amp; KTOC Slot →
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {proofPage && (
        <HighResProofViewerModal
          title={proofPage.label}
          subtitle="Supply-Line source drawing (latest revision)"
          leftPane={{
            label: `Supply-Line p.${proofPage.pageNumber}`,
            src: getUnifiedThumbnailUrl(
              projectId,
              'sl',
              proofPage.pageNumber,
              'hires',
              slDrawings.sourceRevisionUpdatedAt ?? undefined
            ),
            altSrc: getUnifiedThumbnailUrl(
              projectId,
              'sl',
              proofPage.pageNumber,
              'normalized',
              slDrawings.sourceRevisionUpdatedAt ?? undefined
            ),
            altLabel: 'Standard Preview',
          }}
          initialFocusPane="left"
          onClose={() => setProofPage(null)}
        />
      )}
    </main>
  );
};

const styles: Record<string, React.CSSProperties> = {
  page: { flex: 1, padding: '24px 28px', backgroundColor: '#F8FAFC' },
  wrap: { maxWidth: '1280px', margin: '0 auto' },
  topBar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' },
  breadcrumbRow: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
  crumbLink: { background: 'none', border: 'none', color: '#00509E', fontWeight: 600, fontSize: '13px', cursor: 'pointer', padding: 0 },
  switcher: { padding: '6px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '15px', fontWeight: 800, color: '#0F172A', backgroundColor: '#FFFFFF' },
  sapChip: { fontSize: '11.5px', fontFamily: 'monospace', backgroundColor: '#E2E8F0', color: '#334155', padding: '3px 8px', borderRadius: '5px' },
  ms2Badge: { fontSize: '11px', fontWeight: 700, color: '#1E40AF', backgroundColor: '#DBEAFE', padding: '4px 10px', borderRadius: '999px' },
  tabBar: { display: 'flex', gap: '4px', borderBottom: '1px solid #CBD5E1', marginBottom: '18px' },
  tabBtn: { display: 'inline-flex', alignItems: 'center', gap: '8px', borderTop: 'none', borderLeft: 'none', borderRight: 'none', borderBottom: '2.5px solid transparent', backgroundColor: 'transparent', padding: '10px 16px', fontSize: '13.5px', fontWeight: 700, color: '#64748B', cursor: 'pointer' },
  tabBtnActive: { color: '#00509E', borderBottom: '2.5px solid #00509E' },
  readyDot: { fontSize: '10px', fontWeight: 700, color: '#166534', backgroundColor: '#DCFCE7', padding: '1px 6px', borderRadius: '999px' },
  tabContent: { display: 'flex', flexDirection: 'column', gap: '16px' },
  disclaimerBanner: {
    backgroundColor: '#FFFBEB',
    border: '1px solid #F59E0B',
    color: '#92400E',
    borderRadius: '8px',
    padding: '12px 16px',
    fontSize: '13px',
    lineHeight: 1.5,
  },
  controlsRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
  searchInput: { flex: '1 1 280px', maxWidth: '420px', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' },
  sourceChips: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  sheetChipBtn: { backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', color: '#1E40AF', borderRadius: '5px', padding: '3px 8px', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer' },
  sectionCard: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', overflow: 'hidden' },
  sectionHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' },
  sectionTitle: { fontSize: '14px', fontWeight: 700, color: '#0F172A', margin: 0 },
  sectionCount: { fontSize: '11px', fontWeight: 700, color: '#475569', backgroundColor: '#E2E8F0', padding: '2px 8px', borderRadius: '999px' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' },
  th: { textAlign: 'left', padding: '9px 14px', borderBottom: '1px solid #E2E8F0', color: '#475569', fontWeight: 700, whiteSpace: 'nowrap' },
  tr: { borderBottom: '1px solid #F1F5F9' },
  td: { padding: '9px 14px', color: '#0F172A', verticalAlign: 'top' },
  rawHint: { fontSize: '11px', color: '#64748B', marginTop: '2px' },
  badgeGroup: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  verifiedOverrideBadge: { fontSize: '10.5px', fontWeight: 700, color: '#166534', backgroundColor: '#DCFCE7', padding: '2px 7px', borderRadius: '5px' },
  needsVerifyBadge: { fontSize: '10.5px', fontWeight: 700, color: '#92400E', backgroundColor: '#FEF3C7', padding: '2px 7px', borderRadius: '5px' },
  inheritBadge: { fontSize: '10.5px', fontWeight: 600, color: '#6B21A8', backgroundColor: '#F3E8FF', padding: '2px 7px', borderRadius: '5px' },
  provBadge: { fontSize: '10.5px', fontWeight: 600, color: '#334155', backgroundColor: '#F1F5F9', padding: '2px 7px', borderRadius: '5px' },
  proofBtn: { backgroundColor: '#FFFFFF', border: '1px solid #00509E', color: '#00509E', borderRadius: '5px', padding: '3px 9px', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' },
  ofMetaCard: { display: 'flex', gap: '10px', flexWrap: 'wrap', backgroundColor: '#F1F5F9', border: '1px solid #CBD5E1', borderRadius: '8px', padding: '10px 14px', fontSize: '12.5px', color: '#334155' },
  stateCard: { backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '32px 24px', textAlign: 'center', fontSize: '13.5px', color: '#475569' },
  primaryBtn: { backgroundColor: '#00509E', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '8px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
  secondaryBtn: { backgroundColor: '#FFFFFF', color: '#334155', border: '1px solid #CBD5E1', borderRadius: '6px', padding: '8px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' },
};
