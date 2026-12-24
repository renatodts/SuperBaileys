export const departments = {
  notReceiving: 'You are not receiving new conversations.',
  youAreAtTheLimitOf:
    'You are at the limit of open conversations. Resolve some to receive new ones.',
  oneOfThePeopleNoLonger: 'One of the people no longer serves this workspace. Refresh the page.',
  aDepartmentWithThisNameAlready: 'A department with this name already exists.',
  thisWorkspaceAlreadyHas50Departments:
    'This workspace already has 50 departments. Delete one to create another.',
  thisDepartmentNoLongerExistsRefresh: 'This department no longer exists. Refresh the page.',
  workspaceDepartments: 'Workspace departments',
  automatic: 'Automatic',
  manual: 'Manual',
  noPeople: 'No people',
  noNumbers: 'No WhatsApp numbers',
  newDepartment: 'New department',
  addPerson: 'Add person',
  distributeAutomatically: 'Distribute automatically',
  eachNewConversationGoesToOne:
    'Each new conversation goes to one of the people in the department who are using the panel, in turns.',
  workspaceQuickReplies: 'Workspace quick replies',
  newQuickReply: 'New quick reply',
  eGHours: 'E.g. hours',
  eGHelloNomeWeAre: 'E.g. Hello, {{nome}}! We are open Monday to Friday, from 8 am to 6 pm.',
  useANameOfUpTo:
    'Use a name of up to {departmentnamemax} characters and a limit of 1 to {maxopenlimit} conversations.',
  editQ: 'Edit {q}',
  deleteTheDepartmentQItsConversations:
    'Delete the department {q}? Its conversations are left without a department.',
  deleteTheDepartmentUsedByFlows:
    'Delete the department {q}? Its conversations are left without a department. Flows that send customers to it: {flows}. Those customers will still wait for a person, outside this department.',
  editDepartment: 'Edit {department}',
  editShortcut: 'Edit /{shortcut}',
  deleteTheReplyShortcut: 'Delete the reply /{shortcut}?',
  couldntLoadTheDepartments: "Couldn't load the departments.",
  deleted: 'Department deleted.',
  noDepartmentsYet: 'No departments yet.',
  distribution: 'Distribution',
  limitOfOpenConversationsPerPerson: 'Limit of open conversations per person',
  newReply: 'New reply',
  couldntLoadTheQuickReplies: "Couldn't load the quick replies.",
  noQuickRepliesYet: 'No quick replies yet.',
  shortcut: 'Shortcut',
  typeBracesForAVariable: 'Type {{ to use the name of the contact or of whoever is answering.',
  attendantsName: 'Name of whoever is answering',
  botAnswersUntil: 'The bot {bot} will answer the customer until someone takes over.',
  botAnswersOffHours:
    'The bot {bot} will answer the customer outside business hours, until someone takes over.',
  botAnswersAfter:
    'The bot {bot} will answer the customer after {minutes} min, if nobody has taken over.',
  botHintNone:
    'Optional. A bot that answers whoever enters this department until someone takes over.',
  botHintPicked:
    'Answers whoever enters the department until someone takes over. Customers already waiting get no message.',
  botHintInstead: 'In this department it answers instead of the bot of: {numbers}.',
  botHintOff: "This bot is off: until you turn it on, the number's bot may answer.",
  botNoLongerExists: 'That bot no longer exists. Choose another one.',
  noBot: 'No bot',
} as const;
