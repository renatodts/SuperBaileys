export const queues = {
  youAreAtTheLimitOf:
    'You are at the limit of open conversations. Resolve some to receive new ones.',
  oneOfThePeopleNoLonger: 'One of the people no longer serves this company. Refresh the page.',
  aQueueWithThisNameAlready: 'A queue with this name already exists.',
  thisCompanyAlreadyHas50Queues:
    'This company already has 50 queues. Delete one to create another.',
  thisQueueNoLongerExistsRefresh: 'This queue no longer exists. Refresh the page.',
  companyQueues: 'Company queues',
  automatic: 'Automatic',
  manual: 'Manual',
  noPeople: 'No people',
  noNumbers: 'No numbers',
  newQueue: 'New queue',
  addPerson: 'Add person',
  distributeAutomatically: 'Distribute automatically',
  eachNewConversationGoesToOne:
    'Each new conversation goes to one of the people in the queue who are using the panel, in turns.',
  companyQuickReplies: 'Company quick replies',
  newQuickReply: 'New quick reply',
  eGHours: 'E.g. hours',
  eGHelloNomeWeAre: 'E.g. Hello, {{nome}}! We are open Monday to Friday, from 8 am to 6 pm.',
  useANameOfUpTo:
    'Use a name of up to {queuenamemax} characters and a limit of 1 to {maxopenlimit} conversations.',
  editQ: 'Edit {q}',
  deleteTheQueueQItsConversations:
    'Delete the queue {q}? Its conversations are left without a queue.',
  deleteTheQueueUsedByFlows:
    'Delete the queue {q}? Its conversations are left without a queue. Flows that send customers here: {flows}. Those customers will still wait for a person, outside this queue.',
  editQueue: 'Edit {queue}',
  editShortcut: 'Edit /{shortcut}',
  deleteTheReplyShortcut: 'Delete the reply /{shortcut}?',
  separateConversationsByDepartmentChooseThe:
    'Separate conversations by department. Choose the queue of each number in',
  couldntLoadTheQueues: "Couldn't load the queues.",
  loadingQueues: 'Loading queues…',
  noQueuesYet: 'No queues yet.',
  distribution: 'Distribution',
  limitOfOpenConversationsPerPerson: 'Limit of open conversations per person',
  readyMadeTextsForTheTeam:
    'Ready-made texts for the team to use in conversations, by typing / in the message box.',
  newReply: 'New reply',
  couldntLoadTheQuickReplies: "Couldn't load the quick replies.",
  loadingQuickReplies: 'Loading quick replies…',
  noQuickRepliesYet: 'No quick replies yet.',
  shortcut: 'Shortcut',
  useNomeForTheCustomersName:
    "Use {{nome}} for the customer's name and {{atendente}} for the name of whoever is answering.",
  botAnswersUntil: 'The bot {bot} will answer the customer until someone takes over.',
  botAnswersOffHours:
    'The bot {bot} will answer the customer outside business hours, until someone takes over.',
  botAnswersAfter:
    'The bot {bot} will answer the customer after {minutes} min, if nobody has taken over.',
  botHintNone: 'Optional. A bot that answers whoever enters this queue until someone takes over.',
  botHintPicked:
    'Answers whoever enters the queue until someone takes over. Customers already waiting get no message.',
  botHintInstead: 'In this queue it answers instead of the bot of: {numbers}.',
  botHintOff: "This bot is off: until you turn it on, the number's bot may answer.",
  botNoLongerExists: 'That bot no longer exists. Choose another one.',
  noBot: 'No bot',
} as const;
