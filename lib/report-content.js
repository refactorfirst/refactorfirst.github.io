// Derived, non-persisted report content mirrored from the source repository's
// ViewModelFactory, KindStyle, NamedInMore and ReportGuide. The JSON report is
// the input; nothing here changes table filtering/sorting/pagination state.

const KINDS = Object.freeze({
  CYCLES: { family: 'cycle', icon: 'ring' },
  PACKAGEEDGES: { family: 'cycle', icon: 'ring' },
  GOD: { family: 'god-class', icon: 'eye' },
  DATA_CLASS: { family: 'other-smell', icon: 'data' },
  BRAIN_CLASS: { family: 'brain-class', icon: 'brain' },
  BRAIN_METHOD: { family: 'brain-method', icon: 'brain' },
  FEATURE_ENVY: { family: 'feature-envy', icon: 'magnet' },
  INTENSIVE_COUPLING: { family: 'coupling', icon: 'links-tight' },
  DISPERSED_COUPLING: { family: 'coupling', icon: 'links-apart' },
  SHOTGUN_SURGERY: { family: 'coupling', icon: 'shotgun' }
});

const KIND_NAMES = Object.freeze({
  GOD: 'God Class',
  DATA_CLASS: 'Data Class',
  BRAIN_CLASS: 'Brain Class',
  RPB: 'Refused Parent Bequest',
  TB: 'Tradition Breaker',
  SIG_DUP: 'Significant Duplication',
  BRAIN_METHOD: 'Brain Method',
  FEATURE_ENVY: 'Feature Envy',
  INTENSIVE_COUPLING: 'Intensive Coupling',
  DISPERSED_COUPLING: 'Dispersed Coupling',
  SHOTGUN_SURGERY: 'Shotgun Surgery',
  EXCESSIVE_EXTENSIONS: 'Excessive Extensions',
  LARGE_SEALED_HIERARCHY: 'Large Sealed Hierarchy',
  DATA_CLASS_WITH_LOGIC: 'Data Class with Logic'
});

const METHOD_KINDS = new Set([
  'BRAIN_METHOD',
  'FEATURE_ENVY',
  'INTENSIVE_COUPLING',
  'DISPERSED_COUPLING',
  'SHOTGUN_SURGERY'
]);

/** Returns the color family, class/method shape and icon for one finding kind. */
export function kindStyle(anchorId, methodLevel = METHOD_KINDS.has(anchorId)) {
  const style = Object.hasOwn(KINDS, anchorId)
    ? KINDS[anchorId]
    : { family: 'other-smell', icon: '' };
  const cycle = anchorId === 'CYCLES' || anchorId === 'PACKAGEEDGES';
  const shape = cycle ? '' : methodLevel ? 'method' : 'class';
  return {
    family: style.family,
    shape,
    icon: style.icon,
    hasShape: shape.length > 0,
    hasIcon: style.icon.length > 0
  };
}

/** Priority 1, 2 and 3 carry red, orange and yellow flags respectively. */
export function priorityFlag(priority) {
  const number = Number(priority);
  return Number.isInteger(number) && number >= 1 && number <= 3
    ? { hasFlag: true, flagLevel: String(number) }
    : {};
}

function counted(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function kindName(section) {
  const knownName = Object.hasOwn(KIND_NAMES, section?.anchorId)
    ? KIND_NAMES[section.anchorId]
    : undefined;
  return section?.type || knownName || section?.title || 'Finding';
}

function prepareSection(section) {
  const methodLevel = section?.methodLevel ?? METHOD_KINDS.has(section?.anchorId);
  return {
    ...section,
    methodLevel,
    ...kindStyle(section?.anchorId, methodLevel)
  };
}

function summaryKind(anchorId, name, target, methodLevel, countText) {
  return {
    anchorId,
    name,
    target,
    countText,
    ...kindStyle(anchorId, methodLevel)
  };
}

/** Builds the counters and one summary tag for each kind that has findings. */
function buildSummary(data, sections) {
  const classCount = Number(data.classMap?.classCount) || 0;
  const packageCount = Number(data.packageMap?.classCount) || 0;
  const kinds = [];

  if (data.classCycles?.hasCycles && data.classCycles.summary?.length) {
    kinds.push(summaryKind(
      'CYCLES', 'Class cycles', 'Class Cycles', false,
      counted(data.classCycles.summary.length, 'cycle')
    ));
  }
  if (data.packageRelationshipsToRemove?.hasRelationships
      && Number(data.packageRelationshipsToRemove.cycleCount) > 0) {
    kinds.push(summaryKind(
      'PACKAGEEDGES', 'Package cycles', 'Package Relationship Removal Priority', false,
      counted(Number(data.packageRelationshipsToRemove.cycleCount), 'cycle')
    ));
  }

  for (const section of sections) {
    const findings = section.table?.rows?.length ?? 0;
    if (!findings) continue;
    kinds.push(summaryKind(
      section.anchorId,
      kindName(section),
      section.title,
      section.methodLevel,
      section.methodLevel ? counted(findings, 'method') : `${findings} of ${classCount} classes`
    ));
  }

  return { classCount, packageCount, hasKinds: kinds.length > 0, kinds };
}

function classCell(section, row) {
  const headers = section.table?.headers ?? [];
  const classColumn = headers.findIndex(header => /^Class:?$/i.test(String(header).trim()));
  if (classColumn >= 0 && row?.cells?.[classColumn]) return row.cells[classColumn];
  return row?.cells?.find(cell => cell?.path) ?? row?.cells?.[0];
}

function displayClassName(cell) {
  return String(cell?.content ?? 'Unknown class')
    .replace(/^Class:\s*/i, '')
    .replace(/\.(?:java|kt|kts|cs)$/i, '')
    .replace(/\$/g, '.');
}

function classPath(cell, fallback) {
  return String(cell?.path ?? fallback).replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Groups source files named by at least two finding kinds. JSON carries source
 * paths rather than the Java builder's full class names, so the path is the
 * stable identity and also disambiguates equal file names in different folders.
 */
function buildNamedInMore(sections) {
  const byPath = new Map();
  for (const section of sections) {
    for (const row of section.table?.rows ?? []) {
      const cell = classCell(section, row);
      const displayName = displayClassName(cell);
      const path = classPath(cell, displayName);
      if (!path) continue;
      if (!byPath.has(path)) {
        byPath.set(path, { path, name: displayName, kinds: new Map(), rows: 0 });
      }
      const entry = byPath.get(path);
      entry.kinds.set(section.anchorId, (entry.kinds.get(section.anchorId) ?? 0) + 1);
      entry.rows += 1;
    }
  }

  const named = [...byPath.values()]
    .filter(entry => entry.kinds.size >= 2)
    .sort((left, right) => right.kinds.size - left.kinds.size
      || right.rows - left.rows
      || left.path.localeCompare(right.path));
  const shown = named.slice(0, 5);
  const shortNameCounts = shown.reduce((counts, entry) => {
    counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
    return counts;
  }, new Map());

  const classes = shown.map(entry => ({
    name: shortNameCounts.get(entry.name) > 1
      ? entry.path.replace(/\.(?:java|kt|kts|cs)$/i, '')
      : entry.name,
    kinds: sections.filter(section => entry.kinds.has(section.anchorId)).map(section => {
      const times = entry.kinds.get(section.anchorId);
      return {
        anchorId: section.anchorId,
        name: kindName(section),
        target: section.title,
        family: section.family,
        shape: section.shape,
        icon: section.icon,
        hasShape: section.hasShape,
        hasIcon: section.hasIcon,
        times,
        hasTimes: times > 1
      };
    })
  }));

  return {
    hasClasses: named.length > 0,
    hasMore: named.length > 5,
    classes,
    countText: named.length > 5
      ? `The five in the most sections, of ${named.length} classes that come up under two or more kinds of problem.`
      : named.length === 1
        ? '1 class comes up under two or more kinds of problem.'
        : `${named.length} classes come up under two or more kinds of problem.`
  };
}

function wholeNumber(content) {
  const text = String(content ?? '');
  return /^\d{1,9}$/.test(text) ? Number(text) : 0;
}

/** Decorates one raw findings cell before link sanitization and table slicing. */
export function decorateDisharmonyCell(cell, column, priorityColumn, commitColumn, highestCount) {
  const decorated = {
    ...cell,
    hasFlag: false,
    flagLevel: undefined
  };
  delete decorated.countFar;
  delete decorated.countNear;
  if (column === priorityColumn) Object.assign(decorated, priorityFlag(wholeNumber(cell?.content)));
  if (column === commitColumn) {
    const count = wholeNumber(cell?.content);
    if (highestCount > 0 && count > 0) {
      if (3 * count >= 2 * highestCount) decorated.countFar = true;
      else if (3 * count >= highestCount) decorated.countNear = true;
    }
  }
  return decorated;
}

/** Highest Commit Count, or zero when fewer than three rows can be compared. */
export function highestCommitCount(rows, headers) {
  const commitColumn = (headers ?? []).indexOf('Commit Count');
  if (commitColumn < 0 || (rows?.length ?? 0) < 3) return 0;
  return (rows ?? []).reduce(
    (highest, row) => Math.max(highest, wholeNumber(row?.cells?.[commitColumn]?.content)),
    0
  );
}

function guideLimit(anchorId, metric, number, finding, normal, better, measures, flaggedWhen, why, mayMean) {
  return {
    id: `LIMIT_${anchorId}_${metric}`,
    number,
    finding,
    normal,
    better,
    measures,
    flaggedWhen,
    why,
    mayMean,
    ...kindStyle(anchorId, METHOD_KINDS.has(anchorId))
  };
}

const WMC_MEASURES = 'Each method counts 1, then 1 more for each branch point (if, loop, case) in it, added up over every method of the class. A rough count of the paths someone has to keep in their head.';
const TCC_MEASURES = 'The share of method pairs in a class that use at least one field in common. 1 means every method works on the same data; 0 means none do. Here lower is worse.';
const NESTING_MEASURES = 'How many blocks deep the code goes: an if inside a loop inside an if is three.';
const CINT_MEASURES = 'How many different methods of other classes a method calls.';
const CDISP_MEASURES = 'Whether the outside calls go to a few classes (near 0) or to many (near 1).';
const NESTING_WHY_FOR_COUPLING = 'Over 1 asks only that the method has some nesting: its calls sit inside decisions or loops. Without that, a run of calls is usually a simple hand-off.';

// Keep this list in the same kind/metric order as DisharmonyLimits.all(). The
// website cannot import the Java constants, so these rows are an explicit
// rendering mirror rather than a second detector implementation.
const GUIDE_LIMITS = [
  guideLimit('GOD', 'ATFD', "uses of other classes' data", 'God Class', 'up to 5', 'lower',
    'How many other classes this class takes data from, by using their fields.', 'Flagged when it is over 5.',
    'Using the data of a few other classes is normal. Past a handful, the class is working on data it does not own.',
    "The class does other classes' work for them. That work probably belongs with the data."),
  guideLimit('GOD', 'TCC', 'cohesion (0 to 1)', 'God Class', '0.33 or more', 'higher', TCC_MEASURES,
    'Flagged when it is under 0.33.',
    "Below a third, fewer than one pair of methods in three shares any data: the class's methods mostly work apart.",
    'Several unrelated classes are sharing one file. The groups of methods that do share fields are candidates to split out.'),
  guideLimit('GOD', 'WMC', 'complexity of all its methods', 'God Class', 'under 47', 'lower', WMC_MEASURES,
    'Flagged when it is 47 or more.',
    'The source names three levels for this measure: average, high and very high. A class is only flagged at the top one, so an ordinary large class is left alone.',
    'The class is doing several jobs at once. A change to one job risks breaking another, and it is hard to test in pieces.'),
  guideLimit('DATA_CLASS', 'PublicAttrsAndAccessors', 'public fields and accessors', 'Data Class', 'up to 5', 'lower',
    'How many public fields and plain get or set methods a class has.', 'Flagged when it is over 5.',
    'A few exposed values is normal. More than that, and the class is offering its insides to everyone.',
    "Other classes are doing this class's work for it."),
  guideLimit('DATA_CLASS', 'WMC', 'complexity of all its methods', 'Data Class', 'counts when under 47', 'neither', WMC_MEASURES,
    'Part of the finding when it is under 47; on its own it does not make one.',
    'A Data Class holds data, so it is simple. The rule has two branches: a few more exposed values than normal with complexity below the high level, or many more below the very high level. The table gives the looser limit, the one every Data Class is under.',
    'Nothing on its own: low complexity is good. Here it shows the class holds data and leaves the work on that data to other classes.'),
  guideLimit('DATA_CLASS', 'WOC', 'share of methods that do real work (0 to 1)', 'Data Class', '0.33 or more', 'higher',
    "Of the class's methods, the share that are not plain get or set methods. Here lower is worse.",
    'Flagged when it is under 0.33.', 'Under a third, the class is mostly exposed data.',
    'The logic for this data lives in other classes. Often harmless for a plain record of data; worth a look when those other classes are also flagged.'),
  guideLimit('BRAIN_CLASS', 'BrainMethods', 'brain methods', 'Brain Class', 'counts when 1 or more', 'lower',
    "How many of the class's methods are Brain Methods.",
    'Part of the finding when it is 1 or more; on its own it does not make one.',
    'A Brain Class holds at least one Brain Method; its size and complexity decide whether one is enough.',
    "The class's complexity sits in a few long methods. Splitting those is the first step."),
  guideLimit('BRAIN_CLASS', 'LOC', 'lines of code', 'Brain Class', 'under 195', 'lower',
    'Lines of code in the whole class.', 'Flagged when it is 195 or more.',
    "This is the source's very high number of lines for a class. A class with only one Brain Method must be twice as long, and twice as complex, to count.",
    'The class is too big to read as a whole. Its Brain Methods are where to start cutting it down.'),
  guideLimit('BRAIN_CLASS', 'TCC', 'cohesion (0 to 1)', 'Brain Class', '0.5 or more', 'higher', TCC_MEASURES,
    'Flagged when it is under 0.5.',
    "Below half, fewer than half of the pairs of methods have data in common. The line is looser than a God Class's third, because a Brain Class is judged mainly by its size, its complexity and its Brain Methods.",
    "The class's methods work on different data. Groups of methods that share fields may each be a class of their own."),
  guideLimit('BRAIN_CLASS', 'WMC', 'complexity of all its methods', 'Brain Class', 'under 47', 'lower', WMC_MEASURES,
    'Flagged when it is 47 or more.',
    "The source's very high level, the same as for a God Class. A class with only one Brain Method must reach twice this.",
    "The class's logic is too much to follow as a whole. Most of it sits in its Brain Methods."),
  guideLimit('BRAIN_METHOD', 'CYCLO', 'branching', 'Brain Method', 'under 4', 'lower',
    'How many decisions a method makes: one, plus one for every if, loop, case and similar decision. Each one is a branch that needs its own test.',
    'Flagged when it is 4 or more.',
    "The limit is the source's high level for an average method, rounded up. It is strict on its own, which is why a method must also be long, deeply nested and use many variables before it is flagged.",
    'Too many cases handled in one place. Each branch needs its own test, and they rarely all have one.'),
  guideLimit('BRAIN_METHOD', 'LOC', 'lines of code', 'Brain Method', 'up to 65', 'lower',
    'Lines of code in the method.', 'Flagged when it is over 65.',
    'The limit is half of what the source counts as a high number of lines for a whole class: one method should not be half a large class.',
    'The method does several steps that could each be named and tested alone.'),
  guideLimit('BRAIN_METHOD', 'MAXNESTING', 'nesting depth', 'Brain Method', 'under 5', 'lower', NESTING_MEASURES,
    'Flagged when it is 5 or more.',
    'This is the source\'s "deep" level. Each level is one more condition a reader has to remember to know when a line runs.',
    'Tangled conditions. Returning early, or moving the inner block into its own method, usually flattens it.'),
  guideLimit('BRAIN_METHOD', 'NOAV', 'variables used', 'Brain Method', 'up to 7', 'lower',
    'How many different variables a method reads or writes: its parameters, its locals and the fields it touches.',
    'Flagged when it is over 7.',
    'The source ties its word "many" to how much a person can hold in short-term memory.',
    'The method is keeping track of too many things at once, often because it does more than one job.'),
  guideLimit('FEATURE_ENVY', 'ATFD', "uses of other classes' data", 'Feature Envy', 'up to 5', 'lower',
    'How many different fields of other classes the method uses.', 'Flagged when it is over 5.',
    'Using a few outside values is normal. Past a handful, the method is working on data it does not own.',
    'The behaviour lives in the wrong place. It probably belongs with the data it keeps reading.'),
  guideLimit('FEATURE_ENVY', 'FDP', 'other classes whose data it uses', 'Feature Envy', 'counts when 5 or fewer', 'neither',
    'How many different classes the outside data comes from.',
    'Part of the finding when it is 5 or fewer; on its own it does not make one.',
    'Envy is aimed at something: when the outside data comes from only a few classes, there is a clear place the method could move to.',
    'Together with the other two numbers of Feature Envy, a method that would be at home in one of those classes.'),
  guideLimit('FEATURE_ENVY', 'LAA', 'share of the data it uses that is its own (0 to 1)', 'Feature Envy', '0.33 or more', 'higher',
    'Of all the fields a method reads, the share that belong to its own class. Here lower is worse.',
    'Flagged when it is under 0.33.',
    'Under a third means most of what the method works with belongs to someone else.',
    'The method is in the wrong class.'),
  guideLimit('INTENSIVE_COUPLING', 'CDISP', 'spread of those calls across classes (0 to 1)', 'Intensive Coupling', 'counts when under 0.5', 'neither', CDISP_MEASURES,
    'Part of the finding when it is under 0.5; on its own it does not make one.',
    'Under half means the calls bunch on a few classes. When there are only a few more calls than normal, they must bunch tighter, under a quarter.',
    'Nothing on its own. Here it shows the method is tied tightly to a few classes and may belong with them.'),
  guideLimit('INTENSIVE_COUPLING', 'CINT', "calls to other classes' methods", 'Intensive Coupling', 'up to 5', 'lower', CINT_MEASURES,
    'Flagged when it is over 5.',
    'The rule has two branches: just past a handful of calls when they bunch very tightly on a few classes, or more calls than a person can keep in mind when they bunch less. The table gives the lower of the two limits.',
    'The method leans hard on a few classes. A change in any of their methods can break this one.'),
  guideLimit('INTENSIVE_COUPLING', 'MAXNESTING', 'nesting depth', 'Intensive Coupling', 'up to 1', 'lower', NESTING_MEASURES,
    'Flagged when it is over 1.', NESTING_WHY_FOR_COUPLING,
    "The calls into those few classes are mixed into the method's own decisions, so changing either means reading both."),
  guideLimit('DISPERSED_COUPLING', 'CDISP', 'spread of those calls across classes (0 to 1)', 'Dispersed Coupling', 'counts when 0.5 or more', 'neither', CDISP_MEASURES,
    'Part of the finding when it is 0.5 or more; on its own it does not make one.',
    'Half is the line between calls bunched on a few classes and calls scattered across many. From half up, they are scattered.',
    'Nothing on its own. Here it shows the method reaches across the system and is touched by changes almost anywhere.'),
  guideLimit('DISPERSED_COUPLING', 'CINT', "calls to other classes' methods", 'Dispersed Coupling', 'up to 7', 'lower', CINT_MEASURES,
    'Flagged when it is over 7.',
    'More calls than a person can keep in mind: the source sets "many" at the limit of short-term memory.',
    'The method depends on a lot it does not control. A change in any of those methods can break this one.'),
  guideLimit('DISPERSED_COUPLING', 'MAXNESTING', 'nesting depth', 'Dispersed Coupling', 'up to 1', 'lower', NESTING_MEASURES,
    'Flagged when it is over 1.', NESTING_WHY_FOR_COUPLING,
    'The calls scattered across the system are mixed into the method\'s own decisions, so a change almost anywhere means reading this method again.'),
  guideLimit('SHOTGUN_SURGERY', 'CC', 'classes that call it', 'Shotgun Surgery', 'up to 7', 'lower',
    "How many different classes the method's outside callers are in.", 'Flagged when it is over 7.',
    'Many callers in one class is one conversation. The same callers spread over many classes is many.',
    'One change here fans out across the codebase.'),
  guideLimit('SHOTGUN_SURGERY', 'CM', 'methods that call it', 'Shotgun Surgery', 'up to 7', 'lower',
    'How many methods outside its own class call this method.', 'Flagged when it is over 7.',
    'Past what a person can hold in mind, nobody can check every caller by hand.',
    'Changing this method means changing, or at least re-testing, all of them.')
];

/** Builds all derived content needed by the expanded report template. */
export function prepareReportContent(data) {
  const sections = (data.disharmonies ?? []).map(prepareSection);
  return {
    hasPageParts: data.project?.hasAnyDisharmony === true,
    summary: buildSummary(data, sections),
    namedInMore: buildNamedInMore(sections),
    guide: { limits: GUIDE_LIMITS },
    disharmonies: sections
  };
}
