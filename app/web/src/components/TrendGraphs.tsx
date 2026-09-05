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
} from 'recharts';

interface TooltipProps {
  active?: boolean;
  payload?: any[];
  label?: string;
}

// One place for every chart's series colors, instead of each chart
// hand-picking its own hex literals -- still a deliberately larger palette
// than the UI's --l-* tokens (categorical chart series legitimately need
// more distinguishable hues than a 12-color UI system), but at least
// centralized so two charts don't quietly drift onto near-duplicate colors.
const CHART_PALETTE = {
  green: '#22C55E',
  gray: '#6B7280',
  gold: '#D4A017',
  forest: '#2E7D32',
  purple: '#6A1B9A',
  red: '#B71C1C',
  blue: '#3457D5',
  crimson: '#DC2626',
  azure: '#2563EB',
  emerald: '#16A34A',
  orange: '#E8720C',
  teal: '#16A085',
  lavender: '#7B68C4',
} as const;

/* Accountability Chart - Conviction Outcomes */
const AccountabilityChart: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [hoveredSegment, setHoveredSegment] = useState<string | null>(null);

  const data = [
    { name: 'Convicted', value: 87, color: CHART_PALETTE.green, details: '87 of 1,000 cases' },
    { name: 'Unresolved/Acquitted', value: 913, color: CHART_PALETTE.gray, details: '913 cases unresolved' },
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
      {/*
        The old markup put `onClick`/`role="button"`/`tabIndex` on this
        wrapping <div> and then nested a real <button> inside it with no
        handler of its own -- a button whose click only ever worked by
        bubbling up to its fake-button parent, and a keyboard user tabbed
        to the div found Enter/Space did nothing at all (unlike a real
        button, a div's default role="button" has no built-in
        keyboard activation; the browser only does that for you on <button>
        itself). Nested interactive elements are also invalid HTML and
        read as two overlapping controls to a screen reader.

        Now there is exactly one control: the button itself. Larger hit
        area, an accent background so it reads as clickable rather than a
        stray "+", and `aria-expanded` so assistive tech knows the
        chart's current state -- none of which a bare "+" glyph could
        convey on its own.
      */}
      <div className="chart-header-interactive">
        <div>
          <h3>Global exam fraud cases: accountability outcomes</h3>
          <p className="chart-subtext">Estimated conviction rates across 50+ countries</p>
        </div>
        <button
          type="button"
          className="expand-btn"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? "Hide details for Global exam fraud cases: accountability outcomes" : "Show details for Global exam fraud cases: accountability outcomes"}
        >
          {isExpanded ? '−' : '+'}
        </button>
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

/* Reported Scams by Country - Horizontal bar chart */
const StalledCasesChart: React.FC = () => {
  const [isVisible, setIsVisible] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  React.useEffect(() => {
    setIsVisible(true);
  }, []);

  const data = [
    { country: 'Nigeria', percent: 42, fill: CHART_PALETTE.gold },
    { country: 'India', percent: 36, fill: CHART_PALETTE.forest },
    { country: 'USA', percent: 31, fill: CHART_PALETTE.purple },
    { country: 'Pakistan', percent: 24, fill: CHART_PALETTE.red },
    { country: 'China', percent: 18, fill: CHART_PALETTE.blue },
  ];

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const d = payload[0].payload;
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{d.country}</p>
          <p className="tooltip-value">{d.percent}%</p>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      <div className="chart-header-interactive">
        <div>
          <h3>Reported scams by country</h3>
          <p className="chart-subtext">Self-reported figures -- general scam reports, not exam-specific, and no cited source</p>
        </div>
        <button
          type="button"
          className="expand-btn"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? "Hide details for Reported scams by country" : "Show details for Reported scams by country"}
        >
          {isExpanded ? '−' : '+'}
        </button>
      </div>

      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data} layout="vertical" margin={{ top: 20, right: 40, left: 10, bottom: 20 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" horizontal={false} />
          <XAxis type="number" domain={[0, 50]} tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} />
          <YAxis dataKey="country" type="category" tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} width={70} />
          <Tooltip content={<CustomTooltip />} />
          <Bar
            dataKey="percent"
            isAnimationActive={isVisible}
            animationDuration={800}
            radius={[0, 6, 6, 0]}
            label={{ position: 'right', formatter: (v: number) => `${v}%`, fill: 'var(--l-ink)', fontSize: 12, fontWeight: 700 }}
          >
            {data.map((d) => (
              <Cell key={d.country} fill={d.fill} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat danger">
          <span className="stat-label">Highest:</span>
          <span className="stat-value">Nigeria, 42%</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">Lowest:</span>
          <span className="stat-value">China, 18%</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details">
          <p>
            These are self-reported consumer-scam figures, not exam-fraud-specific data, and carry no cited
            primary source -- shown for general context on how differently scam prevalence is perceived across
            these countries, not as evidence for any of DecExam's specific claims.
          </p>
        </div>
      )}
    </div>
  );
};

/* Testing Fee Chart - estimated average candidate fee for a centralized
   job-recruitment/screening test, by country, plus DecExam's own flat fee
   for direct contrast. Vertical bars. */
const TestingFeeChart: React.FC = () => {
  const [isVisible, setIsVisible] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  React.useEffect(() => {
    setIsVisible(true);
  }, []);

  const data = [
    { name: 'USA', fee: 40, fill: CHART_PALETTE.crimson },
    { name: 'China', fee: 10, fill: CHART_PALETTE.gold },
    { name: 'India', fee: 5, fill: CHART_PALETTE.forest },
    { name: 'Pakistan', fee: 3, fill: CHART_PALETTE.azure },
    { name: 'Nigeria', fee: 2, fill: CHART_PALETTE.orange },
    { name: 'DecExam', fee: 1, fill: CHART_PALETTE.green },
  ];

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const d = payload[0].payload;
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{d.name}</p>
          <p className="tooltip-value">${d.fee}</p>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      <div className="chart-header-interactive">
        <div>
          <h3>What a screening test costs a candidate</h3>
          <p className="chart-subtext">Estimated average fee per candidate, centralized job-recruitment tests -- vs. DecExam's own flat fee</p>
        </div>
        <button
          type="button"
          className="expand-btn"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? "Hide details for What a screening test costs a candidate" : "Show details for What a screening test costs a candidate"}
        >
          {isExpanded ? '−' : '+'}
        </button>
      </div>

      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data} margin={{ top: 28, right: 10, left: 0, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" />
          <XAxis dataKey="name" tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} />
          <YAxis type="number" domain={[0, 45]} tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} width={32} />
          <Tooltip content={<CustomTooltip />} />
          <Bar
            dataKey="fee"
            isAnimationActive={isVisible}
            animationDuration={800}
            radius={[6, 6, 0, 0]}
            label={{ position: 'top', formatter: (v: number) => `$${v}`, fill: 'var(--l-ink)', fontSize: 12, fontWeight: 700 }}
          >
            {data.map((d) => (
              <Cell key={d.name} fill={d.fill} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat danger">
          <span className="stat-label">Highest:</span>
          <span className="stat-value">USA, $40</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">Lowest:</span>
          <span className="stat-value">Nigeria, $2</span>
        </div>
        <div className="chart-stat success">
          <span className="stat-label">DecExam:</span>
          <span className="stat-value">$1 flat</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details">
          <p>
            <strong>Estimated averages, not an official global survey:</strong> private employers in many
            countries run screening tests at their own cost and charge candidates nothing -- fees are far more
            common in government recruitment, civil-service exams, and large standardized hiring processes.
            Pakistan's estimate is anchored to real civil-service fee schedules (e.g. the FPSC's published fee
            for BS-16/17 posts); the rest are rough single-number estimates for market modeling, not audited
            figures.
          </p>
          <p>DecExam's own per-candidate fee is a flat $1, regardless of country.</p>
        </div>
      )}
    </div>
  );
};

/* Financial Impact Chart - Line chart, top 3 countries, annual estimate, 2011-2025 */
const CostImpactChart: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);

  const years = [
    '2011', '2012', '2013', '2014', '2015', '2016', '2017', '2018',
    '2019', '2020', '2021', '2022', '2023', '2024', '2025',
  ];
  const india = [40, 50, 65, 85, 110, 130, 150, 180, 210, 220, 250, 290, 340, 410, 480];
  const unitedStates = [25, 28, 30, 35, 40, 45, 55, 70, 95, 80, 75, 83, 90, 93, 98];
  const china = [20, 22, 26, 30, 37, 43, 48, 52, 57, 62, 65, 70, 78, 85, 90];

  const data = years.map((year, i) => ({
    year,
    India: india[i],
    'United States': unitedStates[i],
    China: china[i],
  }));

  const CustomTooltip: React.FC<TooltipProps> = ({ active, payload, label }) => {
    if (active && payload && payload.length) {
      return (
        <div className="custom-tooltip">
          <p className="tooltip-label">{label}</p>
          {payload.map((p) => (
            <p className="tooltip-value" key={p.dataKey} style={{ color: p.color, fontSize: 'var(--l-text-sm)' }}>
              {p.dataKey}: ${p.value}M
            </p>
          ))}
        </div>
      );
    }
    return null;
  };

  return (
    <div className="chart-card-wrapper">
      {/*
        The old markup put `onClick`/`role="button"`/`tabIndex` on this
        wrapping <div> and then nested a real <button> inside it with no
        handler of its own -- a button whose click only ever worked by
        bubbling up to its fake-button parent, and a keyboard user tabbed
        to the div found Enter/Space did nothing at all (unlike a real
        button, a div's default role="button" has no built-in
        keyboard activation; the browser only does that for you on <button>
        itself). Nested interactive elements are also invalid HTML and
        read as two overlapping controls to a screen reader.

        Now there is exactly one control: the button itself. Larger hit
        area, an accent background so it reads as clickable rather than a
        stray "+", and `aria-expanded` so assistive tech knows the
        chart's current state -- none of which a bare "+" glyph could
        convey on its own.
      */}
      <div className="chart-header-interactive">
        <div>
          <h3>Estimated annual financial impact of exam fraud &amp; paper leaks</h3>
          <p className="chart-subtext">Top 3 countries by estimated total, 2011-2025 -- research estimates, not official figures</p>
        </div>
        <button
          type="button"
          className="expand-btn"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? "Hide details for Estimated annual financial impact of exam fraud & paper leaks" : "Show details for Estimated annual financial impact of exam fraud & paper leaks"}
        >
          {isExpanded ? '−' : '+'}
        </button>
      </div>

      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={data} margin={{ top: 20, right: 20, left: 0, bottom: 20 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" />
          <XAxis dataKey="year" tick={{ fill: 'var(--l-ink-soft)', fontSize: 10 }} interval={1} />
          <YAxis
            tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }}
            label={{ value: 'Million USD', angle: -90, position: 'insideLeft', style: { fill: 'var(--l-ink-soft)', fontSize: 11 } }}
          />
          <Tooltip content={<CustomTooltip />} />
          <Legend wrapperStyle={{ fontSize: 'var(--l-text-xs)' }} />
          <Line
            type="monotone"
            dataKey="India"
            name="India (15-yr total: $3.01B)"
            stroke={CHART_PALETTE.crimson}
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={true}
            animationDuration={800}
          />
          <Line
            type="monotone"
            dataKey="United States"
            name="United States (15-yr total: $0.94B)"
            stroke={CHART_PALETTE.azure}
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={true}
            animationDuration={800}
          />
          <Line
            type="monotone"
            dataKey="China"
            name="China (15-yr total: $0.79B)"
            stroke={CHART_PALETTE.emerald}
            strokeWidth={2.5}
            dot={{ r: 3 }}
            isAnimationActive={true}
            animationDuration={800}
          />
        </LineChart>
      </ResponsiveContainer>

      <div className="chart-footer">
        <div className="chart-stat danger">
          <span className="stat-label">India total:</span>
          <span className="stat-value">$3.01B</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">United States total:</span>
          <span className="stat-value">$0.94B</span>
        </div>
        <div className="chart-stat">
          <span className="stat-label">China total:</span>
          <span className="stat-value">$0.79B</span>
        </div>
      </div>

      {isExpanded && (
        <div className="chart-details">
          <p>
            <strong>Estimate, not an official figure:</strong> there is no audited global ledger of exam-fraud
            financial impact. These are research-estimated annual costs -- re-conducted exams, investigation and
            enforcement spending, delayed admissions/hiring cycles, and litigation -- for the three countries
            with the most documented exam-fraud activity, 2011-2025.
          </p>
          <p>
            India's much steeper climb tracks its higher frequency of major paper leaks (see the malpractice and
            incident charts on this page): each large-scale leak typically forces a full re-conduct, which is
            the single biggest driver of cost per incident.
          </p>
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
            <p className="tooltip-value" key={p.dataKey} style={{ color: p.color, fontSize: 'var(--l-text-sm)' }}>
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
      {/*
        The old markup put `onClick`/`role="button"`/`tabIndex` on this
        wrapping <div> and then nested a real <button> inside it with no
        handler of its own -- a button whose click only ever worked by
        bubbling up to its fake-button parent, and a keyboard user tabbed
        to the div found Enter/Space did nothing at all (unlike a real
        button, a div's default role="button" has no built-in
        keyboard activation; the browser only does that for you on <button>
        itself). Nested interactive elements are also invalid HTML and
        read as two overlapping controls to a screen reader.

        Now there is exactly one control: the button itself. Larger hit
        area, an accent background so it reads as clickable rather than a
        stray "+", and `aria-expanded` so assistive tech knows the
        chart's current state -- none of which a bare "+" glyph could
        convey on its own.
      */}
      <div className="chart-header-interactive">
        <div>
          <h3>Estimated cumulative high-stakes test breaches, 2011-2026</h3>
          <p className="chart-subtext">Top 3 impacted countries -- research estimates, not official totals</p>
        </div>
        <button
          type="button"
          className="expand-btn"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? "Hide details for Estimated cumulative high-stakes test breaches, 2011-2026" : "Show details for Estimated cumulative high-stakes test breaches, 2011-2026"}
        >
          {isExpanded ? '−' : '+'}
        </button>
      </div>

      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={data} margin={{ top: 20, right: 20, left: 0, bottom: 20 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.08)" />
          <XAxis dataKey="year" tick={{ fill: 'var(--l-ink-soft)', fontSize: 10 }} interval={1} />
          <YAxis tick={{ fill: 'var(--l-ink-soft)', fontSize: 12 }} />
          <Tooltip content={<CustomTooltip />} />
          <Legend wrapperStyle={{ fontSize: 'var(--l-text-xs)' }} />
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

export { AccountabilityChart, StalledCasesChart, TestingFeeChart, CostImpactChart, CumulativeBreachesChart };
