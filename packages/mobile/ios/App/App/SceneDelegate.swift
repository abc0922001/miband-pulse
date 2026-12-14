import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        // Reuse the storyboard-instantiated UIWindow/AppBridgeViewController when present
        // to avoid creating and discarding a duplicate Capacitor bridge on launch.
        if window == nil {
            let newWindow = UIWindow(windowScene: windowScene)
            newWindow.rootViewController = AppBridgeViewController()
            window = newWindow
        } else if !(window?.rootViewController is AppBridgeViewController) {
            window?.rootViewController = AppBridgeViewController()
        }
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
