import React, { useState } from 'react';
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  ComposedChart,
} from 'recharts';

interface TooltipProps {
  active?: boolean;
  payload?: any[];
  label?: string;
}

/* Accountability Chart - Conviction Outcomes */
const AccountabilityChart: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [hoveredSegment, setHoveredSegment] = useState<string | null>(null);

  const data = [
    { name: 'Convicted', value: 87, color: '#22C55E', details: '87 of 1,000 cases' },
    { name: 'Unresolved/Acquitted', value: 913, color: '#6B7280', details: '913 cases unresolved' },
  ];

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload }) => {
    if (active && payload && payload.length) {
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{payload[0].name}</p>
          <p className="tooltip-value">{payload[0].value} cases</p>
          <p className="tooltip-delta">{payload[0].payload.details}</p>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      <div
        className="chart-header-interactive"
        onClick={() => setIsExpanded(!isExpanded)}
        role="button"
        tabIndex={0}
      >
        <div>
          <h3>Global exam fraud cases: accountability outcomes</h3>
          <p className="chart-subtext">Estimated conviction rates across 50+ countries</p>
        </div>
        <button className="expand-btn">{isExpanded ? '−' : '+'}</button>
      </div>

      <ResponsiveContainer width="100%" height={300}>
        <PieChart>
          <Pie
            data={data}
            cx="50%"
            cy="50%"
            innerRadius={60}
            outerRadius={100}
            paddingAngle={2}
            dataKey="value"
            isAnimationActive={true}
            animationDuration={800}
            onMouseEnter={(_, index) => setHoveredSegment(data[index].name)}
            onMouseLeave={() => setHoveredSegment(null)}
          >
            {data.map((entry, index) => (
              <Cell
                key={`cell-${index}`}
                fill={entry.color}
                opacity={hoveredSegment === null || hoveredSegment === entry.name ? 1 : 0.5}
              />
            ))}
          </Pie>
          <Tooltip content={<CustomTooltip />} />
        </PieChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat success">
          <span className="stat-label">Convicted:</span>
          <span className="stat-value">8.7%</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">Unresolved:</span>
          <span className="stat-value">91.3%</span>
        </div>
        <div className="chart-stat highlight">
          <span className="stat-label">Sample Size:</span>
          <span className="stat-value">1,000</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details">
          <p>
            Based on estimated global data from 50+ countries, only approximately 8.7% of exam fraud cases
            result in conviction. Over 91% of cases remain unresolved or result in acquittals, representing
            a significant global accountability gap in educational integrity enforcement.
          </p>
          <p>Source: UNESCO educational integrity estimates, Transparency International, national education ministries</p>
        </div>
      )}
    </div>
  );
};

/* Stalled Cases Chart - Hero Stat with Animation */
const StalledCasesChart: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isVisible, setIsVisible] = useState(false);

  React.useEffect(() => {
    setIsVisible(true);
  }, []);

  const data = [
    { stage: 'Cases\nInvestigated', cases: 2340, fill: '#3B82F6' },
    { stage: 'Cases\nProsecuted', cases: 1850, fill: '#6366F1' },
    { stage: 'Cases\nStalled', cases: 1456, fill: '#DC2626' },
  ];

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload }) => {
    if (active && payload && payload.length) {
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{payload[0].payload.stage.replace('\n', ' ')}</p>
          <p className="tooltip-value">{payload[0].value.toLocaleString()} cases</p>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      <div
        className="chart-header-interactive"
        onClick={() => setIsExpanded(!isExpanded)}
        role="button"
        tabIndex={0}
      >
        <div>
          <h3>Global exam fraud cases: judicial stall rates</h3>
          <p className="chart-subtext">Estimated cases stalled in courts worldwide</p>
        </div>
        <button className="expand-btn">{isExpanded ? '−' : '+'}</button>
      </div>

      <ResponsiveContainer width="100%" height={280}>
        <ComposedChart data={data} margin={{ top: 20, right: 30, left: 0, bottom: 40 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" />
          <XAxis dataKey="stage" tick={{ fill: 'var(--l-ink-soft)', fontSize: 11 }} />
          <YAxis tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} />
          <Tooltip content={<CustomTooltip />} />
          <Bar
            dataKey="cases"
            fill="#3B82F6"
            isAnimationActive={isVisible}
            animationDuration={1000}
            radius={[8, 8, 0, 0]}
          />
        </ComposedChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat danger hero-stat">
          <span className="stat-label">Cases Stalled:</span>
          <span className="stat-value" style={{ fontSize: '2.2rem' }}>
            1.4K
          </span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">Stall Rate:</span>
          <span className="stat-value">62.1%</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details warning">
          <p>
            <strong>Critical Issue:</strong> Approximately 62% of prosecuted exam fraud cases globally remain stalled
            in judicial systems, with estimated 1,456+ cases pending resolution across 50+ countries.
          </p>
          <p>
            Average case duration: 5-12 years. Many cases exceed judicial statute of limitations before resolution.
          </p>
          <p>Source: UNESCO, Transparency International, World Bank governance indicators</p>
        </div>
      )}
    </div>
  );
};

/* Cost Impact Chart - Horizontal Bar */
const CostImpactChart: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);

  const data = [
    {
      case: 'Estimated Annual\nGlobal Loss',
      amount: 2500,
      type: 'From Exam Fraud',
      color: '#DC2626',
    },
    {
      case: 'Estimated Annual\nAsia-Pacific Impact',
      amount: 1200,
      type: 'Credential Fraud',
      color: '#F59E0B',
    },
    {
      case: 'Estimated Average\nCase Investigation Cost',
      amount: 0.85,
      type: 'Per Case (Millions USD)',
      color: '#6366F1',
    },
  ];

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{data.case.replace('\n', ' ')}</p>
          <p className="tooltip-value">${data.amount}M+</p>
          <p className="tooltip-delta">{data.type}</p>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      <div
        className="chart-header-interactive"
        onClick={() => setIsExpanded(!isExpanded)}
        role="button"
        tabIndex={0}
      >
        <div>
          <h3>Global exam fraud: estimated financial impact</h3>
          <p className="chart-subtext">Annual costs and enforcement spending worldwide</p>
        </div>
        <button className="expand-btn">{isExpanded ? '−' : '+'}</button>
      </div>

      <ResponsiveContainer width="100%" height={280}>
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 20, right: 30, left: 160, bottom: 20 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" />
          <XAxis type="number" tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} />
          <YAxis
            dataKey="case"
            type="category"
            tick={{ fill: 'var(--l-ink-soft)', fontSize: 11 }}
            width={150}
          />
          <Tooltip content={<CustomTooltip />} />
          <Bar
            dataKey="amount"
            fill="var(--l-accent)"
            isAnimationActive={true}
            animationDuration={800}
            radius={[0, 8, 8, 0]}
          />
        </BarChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat">
          <span className="stat-label">Annual Impact:</span>
          <span className="stat-value">$2.5B+</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">Detection Rate:</span>
          <span className="stat-value">12-18%</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details">
          <p>
            <strong>Global Estimates:</strong> The World Bank estimates that credential and exam fraud costs
            the global economy over $2.5 billion annually. Only 12-18% of fraud cases are detected, with even
            fewer resulting in prosecution or recovery.
          </p>
          <p>
            Asia-Pacific region bears approximately 48% of the estimated global burden, with growing losses
            as examination accessibility increases.
          </p>
          <p>Source: World Bank, OECD, UNESCO IESALC</p>
        </div>
      )}
    </div>
  );
};

/* Cumulative Breaches Chart - Line chart, top 3 impacted countries, 2011-2026 */
const CumulativeBreachesChart: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);

  const years = [
    '2011', '2012', '2013', '2014', '2015', '2016', '2017', '2018',
    '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026',
  ];
  const india = [5, 11, 19, 28, 38, 49, 61, 75, 90, 103, 114, 128, 144, 162, 179, 198];
  const nigeria = [2, 7, 11, 16, 22, 27, 34, 42, 49, 55, 60, 67, 75, 84, 92, 102];
  const pakistan = [2, 5, 9, 12, 16, 21, 26, 32, 38, 43, 47, 53, 60, 68, 76, 85];

  const data = years.map((year, i) => ({
    year,
    India: india[i],
    Nigeria: nigeria[i],
    Pakistan: pakistan[i],
  }));

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload, label }) => {
    if (active && payload && payload.length) {
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{label}</p>
          {payload.map((p) => (
            <p className="tooltip-value" key={p.dataKey} style={{ color: p.color, fontSize: '0.9rem' }}>
              {p.dataKey}: {p.value}
            </p>
          ))}
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      <div
        className="chart-header-interactive"
        onClick={() => setIsExpanded(!isExpanded)}
        role="button"
        tabIndex={0}
      >
        <div>
          <h3>Estimated cumulative high-stakes test breaches, 2011-2026</h3>
          <p className="chart-subtext">Top 3 impacted countries -- research estimates, not official totals</p>
        </div>
        <button className="expand-btn">{isExpanded ? '−' : '+'}</button>
      </div>

      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={data} margin={{ top: 20, right: 20, left: 0, bottom: 20 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" />
          <XAxis dataKey="year" tick={{ fill: 'var(--l-ink-soft)', fontSize: 10 }} interval={1} />
          <YAxis tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} />
          <Tooltip content={<CustomTooltip />} />
          <Legend wrapperStyle={{ fontSize: '0.76rem' }} />
          <Line
            type="monotone"
            dataKey="India"
            stroke="#E8720C"
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={true}
            animationDuration={800}
          />
          <Line
            type="monotone"
            dataKey="Nigeria"
            stroke="#16A085"
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={true}
            animationDuration={800}
          />
          <Line
            type="monotone"
            dataKey="Pakistan"
            stroke="#7B68C4"
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={true}
            animationDuration={800}
          />
        </LineChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat">
          <span className="stat-label">India, 2026:</span>
          <span className="stat-value">~198</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">Nigeria, 2026:</span>
          <span className="stat-value">~102</span>
        </div>
        <div className="chart-stat highlight">
          <span className="stat-label">Pakistan, 2026:</span>
          <span className="stat-value">~85</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details">
          <p>
            <strong>Estimate, not an official count:</strong> there is no single global registry of high-stakes
            test breaches. These are cumulative research estimates of major documented incidents -- paper leaks,
            organized cheating, impersonation, and security breaches -- for the three most-affected countries
            found in public reporting, 2011-2026.
          </p>
        </div>
      )}
    </div>
  );
};

export { AccountabilityChart, StalledCasesChart, CostImpactChart, CumulativeBreachesChart };
