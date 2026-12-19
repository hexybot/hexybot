import UIKit

@main
final class Checkout: UIResponder, UIApplicationDelegate {}

@objc(CheckoutScene)
final class CheckoutScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = CheckoutScreen()
        window.makeKeyAndVisible()
        self.window = window
    }
}

final class CheckoutScreen: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let heading = UILabel()
        heading.text = "Checkout"
        heading.font = .preferredFont(forTextStyle: .largeTitle)
        let details = UILabel()
        details.text = "Demo order • $24.00"
        details.font = .preferredFont(forTextStyle: .body)
        details.numberOfLines = 0

        let stack = UIStackView(arrangedSubviews: [heading, details])
        stack.axis = .vertical
        stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: safe.topAnchor, constant: 32),
        ])

        #if SEEDED_REGRESSION
        if traitCollection.preferredContentSizeCategory.isAccessibilityCategory { return }
        #endif

        let button = UIButton(type: .system)
        button.configuration = .filled()
        button.setTitle("Place order", for: .normal)
        button.addAction(UIAction { _ in
            details.text = "Order confirmed"
            button.isHidden = true
        }, for: .touchUpInside)
        stack.addArrangedSubview(button)
    }
}
