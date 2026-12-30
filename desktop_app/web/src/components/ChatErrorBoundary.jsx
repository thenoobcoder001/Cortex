import { Component } from "react";

// A chat file is only data from a folder, and one that can't be shown must not
// take the window with it: the sidebar, approvals and other chats stay usable.
export default class ChatErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous) {
    if (this.state.failed && previous.chatId !== this.props.chatId) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="chat-unshown" role="alert">
        <strong>This chat can&apos;t be shown.</strong>
        <p>Something in its saved file is not as it should be. The file is still in the project, unchanged, and your other chats are not affected.</p>
        <button type="button" className="tdiff-btn" onClick={() => this.setState({ failed: false })}>Try again</button>
      </div>
    );
  }
}
