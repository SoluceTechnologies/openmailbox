const { withMainActivity } = require('expo/config-plugins');

const ON_CREATE_END = '    super.onCreate(null)\n  }\n';

const VIEW_SEND_TO = `
  override fun onNewIntent(intent: Intent) {
    viewSendTo(intent)
    super.onNewIntent(intent)
  }

  private fun viewSendTo(intent: Intent?) {
    if (intent?.action == Intent.ACTION_SENDTO) intent.action = Intent.ACTION_VIEW
  }
`;

function withMailtoSendTo(config) {
  return withMainActivity(config, (activity) => {
    const contents = activity.modResults.contents;
    if (contents.includes('viewSendTo')) return activity;
    if (!contents.includes(ON_CREATE_END)) throw new Error('MainActivity has no onCreate to hand mailto SENDTO intents over');
    activity.modResults.contents = contents
      .replace('import android.os.Bundle\n', 'import android.os.Bundle\nimport android.content.Intent\n')
      .replace(ON_CREATE_END, `    viewSendTo(intent)\n${ON_CREATE_END}${VIEW_SEND_TO}`);
    return activity;
  });
}

module.exports = withMailtoSendTo;
